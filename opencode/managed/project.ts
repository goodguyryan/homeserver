import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join, relative, sep } from "node:path";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { env } from "./server.js";
import { files } from "./routing.js";

export function parse(request: string) {
  const match = /^Set (config|both) ports? to ([1-9]\d{0,4})$/.exec(request);
  if (!match) return null;
  const port = Number(match[2]);
  assert(port <= 65535);
  return { port, targets: match[1] === "config" ? [files[1]] : files };
}
export type Goal = NonNullable<ReturnType<typeof parse>>;
export function format(file: string, port: number) {
  assert(
    files.includes(file) && Number.isInteger(port) && port > 0 && port <= 65535,
    "invalid edit",
  );
  return file === files[0]
    ? "# Service\n\nPort " + port + "\n"
    : '{\n"port":' + port + "\n}\n";
}
export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export function git(cwd: string, ...args: string[]) {
  return execFileSync(
    "git",
    [
      "--no-lazy-fetch",
      "--no-replace-objects",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.autocrlf=false",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    {
      cwd,
      env: {
        ...env(cwd),
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_ALLOW_PROTOCOL: "",
        GIT_OPTIONAL_LOCKS: "0",
      },
      encoding: "utf8",
      windowsHide: true,
      timeout: 10000,
    },
  );
}
export function base(root: string) {
  const dir = join(root, "source");
  if (!existsSync(dir)) {
    mkdirSync(dir);
    git(dir, "init", "-q");
    files.forEach((f, i) =>
      writeFileSync(join(dir, f), format(f, i ? 9073 : 8142)),
    );
    git(dir, "add", "--", ...files);
    git(
      dir,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qm",
      "Initial ports",
    );
  }
  return git(dir, "rev-parse", "HEAD").trim();
}
export function checkout(root: string, name: string) {
  assert(/^[a-zA-Z0-9_-]+$/.test(name));
  const dir = join(root, name);
  if (existsSync(dir)) assert(lstatSync(dir).isDirectory(), "unsafe checkout");
  else
    cpSync(join(root, "source"), dir, {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
  return dir;
}
export function read(dir: string, file: string, paths = files) {
  assert(paths.includes(file));
  let parent = dir;
  for (const part of file.split("/").slice(0, -1)) {
    parent = join(parent, part);
    assert(lstatSync(parent).isDirectory(), "unsafe parent");
  }
  const path = join(dir, file),
    stat = lstatSync(path);
  assert(
    stat.isFile() && stat.nlink === 1 && stat.size <= 32768,
    "unsafe file",
  );
  return readFileSync(path, "utf8");
}
export function edit(
  dir: string,
  owner: string,
  change: { file: string; port: number },
) {
  assert.equal(change.file, owner, "ownership");
  read(dir, owner);
  writeFileSync(join(dir, owner), format(owner, change.port));
}
export type Snapshot = ReturnType<typeof snapshot>;
export type Inspect = (dir: string, revision: string) => Snapshot;
export function snapshot(
  dir: string,
  revision: string,
  paths = files,
  checkoutBase = revision,
) {
  const entries = readdirSync(dir, { recursive: true, withFileTypes: true });
  const names: string[] = [];
  for (const entry of entries) {
    const name = relative(dir, join(entry.parentPath, entry.name))
      .split(sep)
      .join("/");
    if (name.startsWith(".git/")) continue;
    assert(!entry.isSymbolicLink(), "unsafe entry");
    if (entry.isDirectory()) {
      assert(name === ".git" || paths.some((p) => p.startsWith(name + "/")));
      continue;
    }
    names.push(name);
  }
  assert.deepEqual(names.sort(), [...paths].sort());
  assert.equal(git(dir, "rev-parse", "HEAD").trim(), checkoutBase);
  const contents = paths.map((f) => read(dir, f, paths));
  const diff = git(
    dir,
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "HEAD",
    "--",
    ...paths,
  );
  assert(diff.length > 0, "no change");
  return {
    digest: hash(JSON.stringify({ revision, diff, contents })),
    diff,
    contents,
  };
}
// A fixed test program reads data only. No executable project files, shell or dynamic arguments.
export function verify(dir: string, goal: Goal, command: string) {
  assert.equal(command, "check-ports");
  const expected = files.map((file, i) =>
    format(file, goal.targets.includes(file) ? goal.port : i ? 9073 : 8142),
  );
  const program =
    'const fs=require("node:fs");const expected=JSON.parse(process.argv[1]);["README.md","config.json"].forEach((f,i)=>{if(fs.readFileSync(f,"utf8")!==expected[i]){console.log(f);process.exitCode=1}})';
  const result = spawnSync(
    process.execPath,
    ["-e", program, JSON.stringify(expected)],
    {
      cwd: dir,
      env: env(dir),
      encoding: "utf8",
      windowsHide: true,
      timeout: 5000,
    },
  );
  if (result.error || ![0, 1].includes(result.status!) || result.stderr)
    throw Error("blocked test dependency");
  return {
    passed: result.status === 0,
    failed: result.stdout.trim().split(/\r?\n/).filter(Boolean),
  };
}
