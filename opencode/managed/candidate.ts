import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { approved } from "./repository.js";
import { git, hash } from "./project.js";
import type { Role } from "./server.js";

export type Tree = Record<string, string>;
export type Profile = {
  mode?: "inspect";
  repo: string;
  base: string;
  files: Tree;
  test: string;
  check: string;
};
// A distinct, immutable scope for the first read-only run. Neither file
// comes from a checkout. Its base is a content digest, not a Git commit.
export function canary(): Profile {
  const files = {
    "guide.txt": "The example service listens on port 8142.\n",
    "settings.json": '{"port":9073}\n',
  };
  return {
    mode: "inspect",
    repo: "synthetic-port-check",
    base: hash(JSON.stringify(files)),
    files,
    test: "",
    check: "",
  };
}
export const canaryObjective =
  "Compare the documented and configured ports. Cite both files and report any disagreement without changing files.";
export function canaryFile(base: string, files: Tree) {
  const fixture = canary(),
    [key] = Object.keys(files);
  return (
    base === fixture.base &&
    Object.keys(files).length === 1 &&
    Object.hasOwn(fixture.files, key) &&
    files[key] === fixture.files[key]
  );
}
export type Case = "trivial" | "bug" | "multi";
export const objectives = {
  trivial: "Change the service label to Gateway and preserve port behavior.",
  bug: "Fix port validation. Prefer environment over configuration over default. Accept integer ports 1 through 65535 and decimal strings. Reject other inputs with a useful port error.",
  multi:
    "Rename the service to Gateway and change its default port to 8081 in both the loader and the shipped defaults. Preserve overrides.",
};
export function validateTree(files: Tree, scope: string[]) {
  assert.deepEqual(Object.keys(files).sort(), approved(scope).sort());
  for (const text of Object.values(files))
    assert(
      typeof text === "string" &&
        text.length &&
        Buffer.byteLength(text) <= 8192 &&
        text.endsWith("\n") &&
        !/[\0\r\uFFFD]/.test(text),
    );
  return files;
}
function write(dir: string, files: Tree) {
  for (const [name, text] of Object.entries(files)) {
    const path = join(dir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text, { flag: "wx" });
  }
}
// Pinned inputs are loaded only by the trusted profile preparer. Never check
// out the user's working tree or accept paths/commands from the composer.
export function prepare(
  repo: string,
  path: string,
  base: string,
  paths: string[],
  test: string,
): Profile {
  assert(
    /^[a-f0-9]{40}$/.test(base) &&
      git(path, "rev-parse", "--verify", base + "^{commit}").trim() === base,
  );
  approved([...paths, test]);
  const read = (file: string) => {
    const entry = git(path, "ls-tree", "-z", base, "--", file);
    assert.equal(entry.split("\t")[1], file + "\0");
    assert(/^100644 blob [a-f0-9]{40}\t/.test(entry));
    const ref = base + ":" + file;
    assert(Number(git(path, "cat-file", "-s", ref)) <= 8192);
    return git(path, "cat-file", "blob", ref);
  };
  assert(test.endsWith(".test.mjs"));
  const files = validateTree(
    Object.fromEntries(paths.map((p) => [p, read(p)])),
    paths,
  );
  const check = read(test);
  validateTree({ [test]: check }, [test]);
  return { repo, base, files, test, check };
}
export function synthetic(root: string, scenario?: Case) {
  const path = mkdtempSync(join(root, "project-"));
  const files = {
    "loader.mjs":
      'export const label = "Service"\nexport function port(env, config) { return Number(env ?? config ?? 8080) }\n',
    "defaults.json": '{"port":8080,"label":"Service"}\n',
  };
  const test = "loader.test.mjs";
  write(path, {
    ...files,
    [test]: `import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
import {label,port} from "./loader.mjs"
const defaults=JSON.parse(readFileSync("defaults.json","utf8"))
const task=${scenario ? JSON.stringify(scenario) : "process.env.CASE"}
assert.equal(port("23",45),23)
assert.equal(port(undefined,45),45)
assert.equal(port(),task==="multi"?8081:8080)
assert.equal(label,task==="bug"?"Service":"Gateway")
if(task==="multi")assert.deepEqual(defaults,{port:8081,label:"Gateway"})
if(task==="bug"){
 for(const v of [1,65535,"81"]) assert.equal(port(v),Number(v))
 for(const v of [0,65536,-1,"",true,"1e2"," 3",1.5,"12px"])assert.throws(()=>port(v,23),/port/i)
}
console.log("checks complete")
`,
  });
  git(path, "init", "-q");
  git(path, "add", "--", ...Object.keys(files), test);
  git(
    path,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "Port loader",
  );
  return {
    path,
    profile: prepare(
      "port-loader",
      path,
      git(path, "rev-parse", "HEAD").trim(),
      Object.keys(files),
      test,
    ),
  };
}
export function digest(base: string, files: Tree) {
  return hash(
    JSON.stringify([
      base,
      Object.keys(files)
        .sort()
        .map((name) => [name, files[name]]),
    ]),
  );
}
export type Workspace = {
  action: "workspace";
  operation?: "load";
  identity: { task: string; attempt: string; revision: string };
  files: Tree;
  original: Tree;
  test?: string;
  check?: string;
  scenario?: Case;
  patch?: string;
};
function checkout(root: string, files: Tree) {
  const dir = mkdtempSync(join(root, "tree-"));
  write(dir, files);
  git(dir, "init", "-q");
  git(dir, "add", "--", ...Object.keys(files));
  return dir;
}
export function workspace(
  root: string,
  role: Role,
  base: string,
  p: Workspace,
) {
  const paths = Object.keys(p.original);
  validateTree(p.original, paths);
  validateTree(p.files, paths);
  const revision = digest(base, p.files);
  assert.equal(revision, p.identity.revision);
  const result = { identity: p.identity };
  if (role === "flash" || (role === "developer" && p.operation === "load")) {
    if (role === "flash") assert.deepEqual(p.original, p.files);
    const dir = mkdtempSync(join(root, "inspect-"));
    write(dir, p.files);
    return {
      ...result,
      files: Object.fromEntries(
        paths.map((f) => [f, readFileSync(join(dir, f), "utf8")]),
      ),
    };
  }
  const dir = checkout(root, p.original);
  if (role === "developer") {
    for (const f of paths) writeFileSync(join(dir, f), p.files[f]);
    const patch = git(
      dir,
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--",
      ...paths,
    );
    assert(patch && Buffer.byteLength(patch) <= 65536);
    return { ...result, patch };
  }
  assert(role === "tester" || role === "reviewer");
  assert(p.patch && Buffer.byteLength(p.patch) <= 65536);
  // The patch must be the canonical diff of these exact scoped files.
  for (const f of paths) writeFileSync(join(dir, f), p.files[f]);
  assert.equal(
    git(dir, "diff", "--no-ext-diff", "--no-textconv", "--", ...paths),
    p.patch,
  );
  const replay = checkout(root, p.original);
  const patchPath = join(mkdtempSync(join(root, "patch-")), "change.diff");
  writeFileSync(patchPath, p.patch);
  git(replay, "apply", "--index", "--whitespace=nowarn", patchPath);
  for (const f of paths)
    assert.equal(readFileSync(join(replay, f), "utf8"), p.files[f]);
  if (role === "reviewer") return { ...result, patchHash: hash(p.patch) };
  assert(p.test && p.check && p.test.endsWith(".test.mjs"));
  approved([...paths, p.test]);
  write(replay, { [p.test]: p.check });
  const run = spawnSync(
    process.execPath,
    [
      "--permission",
      "--allow-fs-read=" + replay,
      "--max-old-space-size=128",
      "--test",
      "--experimental-test-isolation=none",
      p.test,
    ],
    {
      cwd: replay,
      env: { SystemRoot: process.env.SystemRoot, CASE: p.scenario },
      windowsHide: true,
      timeout: 5000,
      killSignal: "SIGKILL",
      maxBuffer: 32768,
      encoding: "utf8",
    },
  );
  const passed =
    !run.error && run.status === 0 && /^#? ?(?:✔|ok) /m.test(run.stdout);
  // Send only a fixed diagnostic category. Test output can contain hidden
  // assertions, source, absolute paths or arbitrary repository text.
  const log = String(run.stdout) + String(run.stderr);
  const failure = passed
    ? undefined
    : run.error
      ? "execution limit or startup failure"
      : /ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND/.test(log)
        ? "missing dependency"
        : /SyntaxError/.test(log)
          ? "syntax error"
          : /Missing expected exception/.test(log)
            ? "invalid input was accepted"
            : /ERR_ASSERTION/.test(log)
              ? "assertion failed"
              : "project test failed";
  return {
    ...result,
    passed,
    exit: run.status,
    failure,
    logHash: hash(log),
  };
}
