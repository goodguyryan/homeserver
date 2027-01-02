// Committed development inputs. Never execute a project on the native host.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, basename, resolve } from "node:path";
import {
  shareable,
  ref,
  safe,
  head,
  digest,
  type Snapshot,
} from "./snapshot.js";
import { createHash } from "node:crypto";
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

type Files = Record<string, string>;
export type BuildTree = { base: string; files: Files; digest: string };
export type Edit = {
  path: string;
  before: string | null;
  after: string | null;
};
const protectedFile = (path: string) =>
  /(^|\/)(package(?:-lock)?\.json|tsconfig\.json|Dockerfile|\.gitignore|\.gitattributes|\.dockerignore)$/.test(
    path,
  );
function run(repo: string, args: string[], input?: string, index?: string) {
  return execFileSync(
    "git",
    [
      "--no-replace-objects",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.autocrlf=false",
      "-c",
      "commit.gpgSign=false",
      "-c",
      "user.name=Local candidate",
      "-c",
      "user.email=local@example.invalid",
      ...args,
    ],
    {
      cwd: repo,
      encoding: "utf8",
      windowsHide: true,
      input,
      timeout: 10000,
      maxBuffer: 16 * 1024 * 1024,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        GIT_NO_LAZY_FETCH: "1",
        GIT_ALLOW_PROTOCOL: "",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_TERMINAL_PROMPT: "0",
        ...(index ? { GIT_INDEX_FILE: index } : {}),
      },
    },
  );
}
function eligible(path: string) {
  return (
    (safe(path) ||
      (/(^|\/)(?:Dockerfile|LICENSE|Makefile|\.gitignore|\.gitattributes|\.dockerignore|[\w-]+\.(?:ps1|patch))$/i.test(
        path,
      ) &&
        safe(path.replace(/[^/]+$/, "input.txt")))) &&
    /^[a-zA-Z0-9_./ -]+$/.test(path) &&
    !path.split("/").some((p) => p.endsWith("."))
  );
}
export function complete(base: string, files: Files): BuildTree {
  assert(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(base));
  const entries = Object.entries(files).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const names = new Set<string>();
  let bytes = 0;
  assert(entries.length <= 2048);
  for (const [path, content] of entries) {
    const folded = path.toLowerCase();
    assert(
      eligible(path) && !names.has(folded),
      "Unsupported or conflicting build path: " + path,
    );
    names.add(folded);
    assert(
      shareable(content) &&
        Buffer.from(content).toString() === content &&
        Buffer.byteLength(content) <= 1024 * 1024,
      "Ineligible build input: " + path,
    );
    bytes += Buffer.byteLength(content);
    assert(bytes <= 8 * 1024 * 1024, "Build tree exceeds 8 MiB");
  }
  for (const path of names) {
    const parts = path.split("/");
    while (parts.length > 1) {
      parts.pop();
      assert(!names.has(parts.join("/")), "Conflicting build paths");
    }
  }
  assert(entries.length);
  for (const [path, content] of entries) {
    if (!/(^|\/)package\.json$/.test(path)) continue;
    const pkg = JSON.parse(content);
    const lock = path.replace(/package\.json$/, "package-lock.json");
    if (
      Object.keys(pkg.dependencies ?? {}).length ||
      (pkg.devDependencies &&
        Object.hasOwn(files, path.replace(/package\.json$/, "tsconfig.json")))
    )
      assert(Object.hasOwn(files, lock), "Missing build input: " + lock);
  }
  return {
    base,
    files: Object.fromEntries(entries),
    digest: hash(JSON.stringify([base, entries])),
  };
}

export function buildTree(repo: string, source: Snapshot) {
  digest(source);
  const base = source.revision;
  assert.equal(
    source.repository,
    basename(realpathSync.native(repo)),
    "Wrong project",
  );
  assert.equal(
    realpathSync.native(run(repo, ["rev-parse", "--absolute-git-dir"]).trim()),
    resolve(realpathSync.native(repo), ".git"),
  );
  assert(head(repo, source.branch) === base, "Stale base");
  assert(
    realpathSync.native(run(repo, ["rev-parse", "--show-toplevel"]).trim()) ===
      realpathSync.native(repo),
  );
  const files: Files = Object.create(null);
  const rows = run(repo, ["ls-tree", "-rlz", base]).split("\0").filter(Boolean);
  assert(
    rows.length <= 2048 &&
      rows.length === Object.keys(source.files).length + source.omitted,
    "Incomplete inventory",
  );
  for (const row of rows) {
    const m = /^100644 blob ([a-f0-9]+)\s+(\d+)\t([^\0]+)$/.exec(row);
    const path = row.slice(row.indexOf("\t") + 1);
    assert(
      m && eligible(path) && Number(m[2]) <= 1024 * 1024,
      "Unsupported build input: " + path,
    );
    const content = run(repo, ["cat-file", "blob", m[1]]);
    if (Object.hasOwn(source.files, path))
      assert.equal(source.files[path], content);
    files[path] = content;
  }
  assert(Object.keys(source.files).every((p) => Object.hasOwn(files, p)));
  assert.equal(head(repo, source.branch), base);
  return complete(base, files);
}

export function integrate(tree: BuildTree, edits: Edit[]) {
  assert.equal(complete(tree.base, tree.files).digest, tree.digest);
  assert(edits.length > 0 && edits.length <= 64);
  const files = { ...tree.files },
    seen = new Set<string>();
  for (const { path, before, after } of edits) {
    assert(
      eligible(path) && !seen.has(path) && !protectedFile(path),
      "Invalid edit",
    );
    seen.add(path);
    const exists = Object.hasOwn(files, path);
    assert.equal(
      exists ? hash(files[path]) : null,
      before,
      "Conflicting edit: " + path,
    );
    if (after === null) {
      assert(exists);
      delete files[path];
    } else {
      assert(
        typeof after === "string" &&
          after !== files[path] &&
          Buffer.byteLength(after) <= 1024 * 1024,
      );
      files[path] = after;
    }
  }
  return complete(tree.base, files);
}

// Use a private index and Git plumbing. No checkout, clean, reset, filter
// driver, patch against the user's worktree, or overwrite of an existing ref.
export function keepLocal(
  repo: string,
  source: Snapshot,
  edits: Edit[],
  branch: string,
  verified: string,
  authorize: () => void,
) {
  assert(/^candidate-[a-z0-9-]{1,60}$/.test(branch));
  const original = buildTree(repo, source);
  const tree = integrate(original, edits);
  assert.equal(verified, tree.digest, "Unverified candidate");
  authorize();
  const directory = mkdtempSync(join(tmpdir(), "candidate-"));
  const index = join(directory, "index");
  try {
    const git = (args: string[], input?: string) =>
      run(repo, args, input, index).trim();
    const records = edits.map(({ path, after: content }) => {
      if (content === null)
        return "0 " + "0".repeat(tree.base.length) + "\t" + path + "\0";
      const blob = git(["hash-object", "-w", "--stdin"], content);
      return "100644 " + blob + "\t" + path + "\0";
    });
    git(["read-tree", tree.base]);
    git(["update-index", "-z", "--index-info"], records.join(""));
    const commit = git([
      "commit-tree",
      git(["write-tree"]),
      "-p",
      tree.base,
      "-m",
      "Verified local candidate " + verified,
    ]);
    authorize();
    git(
      ["update-ref", "--stdin"],
      "start\nverify " +
        ref(source.branch) +
        " " +
        tree.base +
        "\ncreate refs/heads/" +
        branch +
        " " +
        commit +
        "\nprepare\ncommit\n",
    );
    return commit;
  } finally {
    for (const file of [index, index + ".lock"])
      if (existsSync(file)) unlinkSync(file);
    rmdirSync(directory);
  }
}
