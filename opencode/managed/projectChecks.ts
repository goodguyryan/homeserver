import assert from "node:assert/strict";
import {
  mkdirSync,
  readFileSync,
  existsSync,
  symlinkSync,
  cpSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { join, dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import type { BuildTree } from "./buildTree.js";
import { hash } from "./project.js";
import { clean } from "./snapshot.js";

// Only an enrollment may select executable commands. The model can select a
// named check, never an argv, shell string, installation or working directory.
export type Check = "typecheck" | "build" | "tests";
export type Recipe = {
  directory?: string;
  dependencies?: "locked" | "none";
  checks?: Partial<Record<Check, string[]>>;
};
export function recipeFor(tree: BuildTree, recipe: Recipe = {}) {
  const directory = recipe.directory ?? "";
  assert(
    !directory ||
      directory.split("/").every((x) => /^[a-zA-Z0-9_-][\w-]*$/.test(x)),
  );
  const prefix = directory ? directory + "/" : "";
  const locked = recipe.dependencies
    ? recipe.dependencies === "locked"
    : !!tree.files[prefix + "package-lock.json"];
  const checks: Partial<Record<Check, string[]>> =
    recipe.checks ??
    (tree.files[prefix + "tsconfig.json"]
      ? {
          typecheck: ["tsc", "--noEmit"],
          build: ["tsc"],
          tests: ["node", "--test"],
        }
      : { tests: ["node", "--test"] });
  assert(checks.tests);
  for (const [key, args] of Object.entries(checks)) {
    assert(
      ["typecheck", "build", "tests"].includes(key) &&
        Array.isArray(args) &&
        ["node", "npm", "tsc"].includes(args[0]) &&
        (args.length > 1 || args[0] === "tsc") &&
        args.length <= 24 &&
        args.every(
          (x) => typeof x === "string" && x.length <= 512 && !x.includes("\0"),
        ),
    );
  }
  return { directory, prefix, locked, checks };
}
export function checkNames(tree: BuildTree, recipe?: Recipe, only?: Check) {
  const { checks } = recipeFor(tree, recipe);
  if (only) assert(Object.hasOwn(checks, only));
  return (["typecheck", "build", "tests"] as Check[]).filter(
    (name) =>
      checks[name] &&
      (!only || only === name || (only === "tests" && name === "build")),
  );
}
function dependencies(
  tree: BuildTree,
  cache: string,
  prefix: string,
  cwd: string,
) {
  const raw = tree.files[prefix + "package-lock.json"];
  assert(raw, "Missing lock");
  const lock = JSON.parse(raw);
  const src = existsSync(join(cache, hash(raw), "package-lock.json"))
    ? join(cache, hash(raw))
    : cache;
  const pinned = JSON.parse(
    readFileSync(join(src, "package-lock.json"), "utf8"),
  );
  const manifest = JSON.parse(tree.files[prefix + "package.json"]);
  assert(lock.lockfileVersion === 3 && lock.packages[""]);
  for (const kind of ["dependencies", "devDependencies"]) {
    assert.deepEqual(lock.packages[""][kind] ?? {}, manifest[kind] ?? {});
    for (const name of Object.keys(manifest[kind] ?? {}))
      assert(lock.packages["node_modules/" + name]);
  }
  for (const [path, item] of Object.entries<any>(lock.packages)) {
    if (!path) continue;
    assert(
      /^node_modules\/(?:@[\w.-]+\/)?[\w-][\w.-]*(?:\/node_modules\/(?:@[\w.-]+\/)?[\w-][\w.-]*)*$/.test(
        path,
      ) &&
        item.integrity &&
        !item.link,
    );
    assert.deepEqual(
      item,
      pinned.packages[path],
      "Unapproved lock entry " + path,
    );
    if (item.optional || path.slice(13).includes("/node_modules/")) continue;
    const target = resolve(src, path),
      link = join(cwd, path);
    assert.equal(
      JSON.parse(readFileSync(join(target, "package.json"), "utf8")).version,
      item.version,
    );
    mkdirSync(dirname(link), { recursive: true });
    if (process.platform === "win32") cpSync(target, link, { recursive: true });
    else symlinkSync(target, link, "dir");
  }
  // npm scripts resolve only binaries supplied by the approved cache.
  if (
    process.platform !== "win32" &&
    existsSync(join(src, "node_modules/.bin"))
  )
    symlinkSync(
      resolve(src, "node_modules/.bin"),
      join(cwd, "node_modules/.bin"),
      "dir",
    );
}
export function testProject(
  root: string,
  cache: string,
  tree: BuildTree,
  recipe?: Recipe,
  only?: Check,
) {
  const { directory, prefix, locked, checks } = recipeFor(tree, recipe);
  const selected = checkNames(tree, recipe, only);
  const scratch = mkdtempSync(join(root, "check-"));
  const cwd = join(scratch, directory);
  try {
    for (const [path, data] of Object.entries(tree.files)) {
      const file = join(scratch, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, data, { flag: "wx" });
    }
    if (locked) dependencies(tree, cache, prefix, cwd);
    const logs: string[] = [];
    const commands: Check[] = [];
    const run = (name: Check) => {
      const args = checks[name];
      if (!args || !selected.includes(name)) return 0;
      commands.push(name);
      const [command, ...rest] = args;
      const exe = command === "npm" ? "npm" : process.execPath;
      const argv =
        command === "tsc"
          ? [join(cwd, "node_modules/typescript/bin/tsc"), ...rest]
          : rest;
      const result = spawnSync(exe, argv, {
        cwd,
        windowsHide: true,
        encoding: "utf8",
        timeout: 45000,
        killSignal: "SIGKILL",
        maxBuffer: 384 * 1024,
        env: {
          PATH:
            process.platform === "win32"
              ? process.env.PATH
              : "/usr/local/bin:/usr/bin:/bin",
          SystemRoot: process.env.SystemRoot,
          HOME: scratch,
          TMPDIR: scratch,
          TEMP: scratch,
          TMP: scratch,
          NO_COLOR: "1",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_TERMINAL_PROMPT: "0",
          npm_config_offline: "true",
          npm_config_update_notifier: "false",
          npm_config_ignore_scripts: "true",
          npm_config_audit: "false",
        },
      });
      logs.push(
        name + " exit " + (result.status ?? -1),
        result.stdout ?? "",
        result.stderr ?? "",
      );
      if (
        command === "node" &&
        rest.includes("--test") &&
        /^(?:#|ℹ) tests 0\s*$/m.test(result.stdout ?? "")
      )
        return 1;
      return result.status ?? -1;
    };
    const typecheck = run("typecheck"),
      build = run("build"),
      tests = run("tests");
    const log = logs.join("\n");
    const summary = log
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter(
        (x) =>
          x &&
          clean(x) &&
          /error|fail|!==|# pass|^not ok|assert|warning/i.test(x),
      )
      .slice(0, 6)
      .map((x) => x.slice(0, 190));
    return {
      digest: tree.digest,
      typecheck,
      build,
      tests,
      logHash: hash(log),
      summary,
      commands,
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
