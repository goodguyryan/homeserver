import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

// Shared by the native host, controller and workers. The only source of bytes
// is a regular blob in one pinned tree. Never dereference working tree paths.
export type Snapshot = {
  repository: string;
  branch?: string;
  development?: true;
  revision: string;
  files: Record<string, string>;
  dirty: boolean;
  omitted: number;
};
export const safe = (path: string) =>
  path.length <= 240 &&
  !/[\\:\p{Cc}\p{Cf}]/u.test(path) &&
  path
    .split("/")
    .every(
      (p) =>
        p &&
        p.trim() === p &&
        !p.startsWith(".") &&
        p.toLowerCase() !== "build" &&
        !/^(?:node_modules|vendor|dist|target|coverage|private|secrets?|credentials?|__proto__|con|nul|prn|aux|com\d|lpt\d)(?:\.|$)/i.test(
          p,
        ),
    ) &&
  !/(?:secret|credential|passw(?:or)?d|api[-_]?key|token|id_rsa|\.env\b)/i.test(
    path,
  ) &&
  /\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|scala|cs|cpp|cc|c|h|hpp|php|lua|sh|css|html|vue|svelte|md|txt|sql|toml|json|ya?ml)$/i.test(
    path,
  );
export const clean = (s: string) =>
  !/[\0\uFFFD]|-----BEGIN [^-]*PRIVATE KEY|(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-|AKIA|AIza)[a-zA-Z0-9_-]{12,}|(?:password|passwd|secret|credential|api[_-]?key|access[_-]?key|token|authorization)["']?\s*[:=]\s*["'\x60]?\S{4,}|:\/\/[^\s/:]+:[^\s/@]+@|[a-z0-9+/_=-]{48,}/i.test(
    s,
  );
// Explicitly enrolled source may contain hashes, code that handles authentication,
// and lock integrity records. Reject credential literals and non-text bytes.
// Enrollment still requires independent source review. Never infer consent from this filter.
export function shareable(text: string) {
  return !/[\0\uFFFD]|-----BEGIN [^-]*PRIVATE KEY|(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-|AKIA|AIza)[a-zA-Z0-9_-]{12,}|:\/\/[^\s/:]+:[^\s/@]+@|(?:password|passwd|secret|credential|api[_-]?key|access[_-]?key|token|authorization)["']?\s*[:=]\s*["'\x60](?:Bearer\s+)?[a-zA-Z0-9+/_=-]{12,}["'\x60]/i.test(
    text,
  );
}
export function digest(s: Snapshot) {
  assert(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(s.revision));
  assert(/^[^./\\:\p{Cc}][^/\\:\p{Cc}]{0,119}$/u.test(s.repository));
  assert(
    typeof s.dirty === "boolean" &&
      Number.isSafeInteger(s.omitted) &&
      s.omitted >= 0,
  );
  const entries = Object.entries(s.files);
  assert(
    entries.length > 0 && entries.length <= (s.development ? 2048 : 512),
    "No eligible source or over 512 files",
  );
  for (const [path, code] of entries)
    assert(
      safe(path) &&
        typeof code === "string" &&
        (s.development ? shareable(code) : clean(code)),
      "Ineligible source",
    );
  const bytes = JSON.stringify(s.files);
  assert(
    Buffer.byteLength(bytes) <= (s.development ? 4 * 1024 * 1024 : 288 * 1024),
    "Snapshot exceeds 288 KiB",
  );
  return createHash("sha256").update(bytes).digest("hex");
}
function git(directory: string, ...args: string[]) {
  return execFileSync(
    "git",
    [
      "--no-replace-objects",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.untrackedCache=false",
      ...args,
    ],
    {
      cwd: directory,
      encoding: "utf8",
      timeout: 10000,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_NO_LAZY_FETCH: "1",
        GIT_TERMINAL_PROMPT: "0",
      },
    },
  );
}
export function ref(branch?: string) {
  if (branch === undefined) return "HEAD";
  assert(/^candidate-[a-z0-9-]{1,60}$/.test(branch));
  return "refs/heads/" + branch;
}
export function head(directory: string, branch?: string) {
  return git(
    directory,
    "rev-parse",
    "--verify",
    ref(branch) + "^{commit}",
  ).trim();
}
export function snapshot(
  root: string,
  directory: string,
  purpose: "investigate" | "develop" = "investigate",
  branch?: string,
) {
  const dir = realpathSync.native(directory);
  assert(
    realpathSync.native(dirname(directory)) === dirname(dir) &&
      basename(dir) === basename(directory) &&
      dirname(dir) === realpathSync.native(root) &&
      !basename(dir).startsWith("."),
    "Select a workspace project root",
  );
  assert(
    realpathSync.native(git(dir, "rev-parse", "--show-toplevel").trim()) ===
      dir,
  );
  assert(
    realpathSync.native(git(dir, "rev-parse", "--absolute-git-dir").trim()) ===
      resolve(dir, ".git"),
  );
  assert(!branch || purpose === "develop");
  const revision = head(dir, branch),
    files: Record<string, string> = Object.create(null);
  const rows = git(dir, "ls-tree", "-rlz", revision)
    .split("\0")
    .filter(Boolean);
  let omitted = 0,
    size = 0;
  for (const row of rows) {
    const match = /^100(?:644|755) blob ([a-f0-9]+)\s+(\d+)\t(.+)$/u.exec(row);
    if (!match || !safe(match[3]) || match[3].includes("\uFFFD")) {
      omitted++;
      continue;
    }
    const [, oid, length, path] = match;
    if (
      purpose === "develop" &&
      (/(^|\/)package-lock\.json$/.test(path) ||
        Number(length) > 288 * 1024 ||
        Object.keys(files).length >= 2048)
    ) {
      omitted++;
      continue;
    }
    assert(Number(length) <= 288 * 1024, "Oversize source");
    const code = git(dir, "cat-file", "blob", oid);
    if (!(purpose === "develop" ? shareable(code) : clean(code))) {
      omitted++;
      continue;
    }
    if (purpose === "develop") {
      const cost = Buffer.byteLength(JSON.stringify([path, code])) + 1;
      if (size + cost + 2 > 4 * 1024 * 1024) {
        omitted++;
        continue;
      }
      size += cost;
    } else size += Number(length);
    if (purpose !== "develop")
      assert(
        size <= 288 * 1024 && Object.keys(files).length < 512,
        "Oversize project",
      );
    files[path] = code;
  }
  const dirty = !!git(
    dir,
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=normal",
    "--ignore-submodules=all",
  );
  const tree: Snapshot = {
    ...(purpose === "develop"
      ? { development: true, ...(branch ? { branch } : {}) }
      : {}),
    repository: basename(dir),
    revision,
    files,
    dirty,
    omitted,
  };
  digest(tree);
  assert(head(dir, branch) === revision, "HEAD moved during snapshot");
  return tree;
}
