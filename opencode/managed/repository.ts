import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, lstatSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { grant } from "./control.js";
import { git, hash, read, snapshot } from "./project.js";
import { env } from "./server.js";
import type { Work } from "./work.js";

export type Edit = { file: string; find: string; replace: string };
const command = "check-selected";
export function approved(paths: string[]) {
  assert(paths.length >= 1 && paths.length <= 3, "approve one to three paths");
  assert(
    new Set(paths.map((p) => p.toLowerCase())).size === paths.length,
    "duplicate path",
  );
  for (const path of paths) {
    assert(
      path.length <= 160 &&
        path
          .split("/")
          .every(
            (part) =>
              /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(part) &&
              !part.endsWith(".") &&
              !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part),
          ),
      "unsafe path",
    );
    assert(
      !/(^|\/)(agents\.md|claude\.md|opencode\.jsonc?|id_rsa|id_ed25519|.*(?:credentials?|secrets?|\.env|\.pem|\.key|\.pfx).*)$/i.test(
        path,
      ),
      "private path",
    );
  }
  return [...paths];
}

export function parseEdits(request: string, files: string[]) {
  assert(
    request.startsWith("Manage ") && Buffer.byteLength(request) <= 3072,
    "expected a bounded Manage request",
  );
  const data = JSON.parse(request.slice(7));
  assert.deepEqual(Object.keys(data), ["edits"]);
  const edits: Edit[] = data.edits;
  assert(
    Array.isArray(edits) && edits.length === files.length,
    "scope mismatch",
  );
  for (const e of edits) {
    assert.deepEqual(Object.keys(e).sort(), ["file", "find", "replace"]);
    assert(
      typeof e.find === "string" &&
        e.find &&
        typeof e.replace === "string" &&
        e.find !== e.replace &&
        !e.replace.includes("\0"),
      "invalid edit",
    );
  }
  assert.deepEqual(
    edits.map((e) => e.file).sort(),
    [...files].sort(),
    "scope mismatch",
  );
  return files.map((f) => edits.find((e) => e.file === f)!);
}

// Read named Git objects only. Never copy a user's checkout, hooks, config or remotes.
function importBlobs(root: string, repo: string, files: string[]) {
  const directory = resolve(repo);
  assert(
    !directory.startsWith("\\\\") && lstatSync(directory).isDirectory(),
    "local Git root required",
  );
  assert(
    git(directory, "rev-parse", "--show-prefix").trim() === "",
    "repository root required",
  );
  const revision = git(
    directory,
    "rev-parse",
    "--verify",
    "HEAD^{commit}",
  ).trim();
  const original = files.map((file) => {
    const entry = git(directory, "ls-tree", "-z", revision, "--", file);
    const match = /^100644 blob ([\da-f]{40,64})\t([^\0]+)\0$/.exec(entry);
    assert(
      match && match[2] === file,
      "require a tracked, non-executable regular file",
    );
    const size = Number(git(directory, "cat-file", "-s", match[1]));
    assert(size > 0 && size <= 16384, "unsupported blob size");
    const text = git(directory, "cat-file", "blob", match[1]);
    assert(
      !/[\0\uFFFD]/.test(text) && Buffer.byteLength(text) === size,
      "require UTF-8 text",
    );
    return text;
  });
  const source = join(root, "source");
  if (!existsSync(source)) {
    mkdirSync(source);
    git(source, "init", "-q");
    files.forEach((file, i) => {
      const path = join(source, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, original[i], { flag: "wx" });
    });
    git(source, "add", "--", ...files);
    git(
      source,
      "-c",
      "user.name=Managed",
      "-c",
      "user.email=offline@example.invalid",
      "commit",
      "-qm",
      "Approved files from " + revision,
    );
  }
  files.forEach((file, i) =>
    assert.equal(read(source, file, files), original[i], "source changed"),
  );
  const localBase = git(source, "rev-parse", "HEAD").trim();
  return { revision, original, localBase };
}

function checkFile(dir: string, file: string, text: string) {
  if (/\.json$/i.test(file)) {
    try {
      JSON.parse(text);
    } catch {
      return false;
    }
  }
  if (/\.[cm]?js$/i.test(file)) {
    // Syntax only. Feed source on stdin so no project entry point or loader runs.
    const result = spawnSync(
      process.execPath,
      [
        "--check",
        "--input-type=" + (file.endsWith(".cjs") ? "commonjs" : "module"),
      ],
      {
        input: text,
        cwd: dir,
        env: env(dir),
        windowsHide: true,
        timeout: 5000,
      },
    );
    if (result.error || ![0, 1].includes(result.status!))
      throw Error("blocked syntax checker");
    return result.status === 0;
  }
  return true;
}
export function replaceLiteral(text: string, { find, replace }: Edit) {
  assert(
    text.includes(find) && text.indexOf(find) === text.lastIndexOf(find),
    "require one exact match per file",
  );
  return text.replace(find, () => replace);
}
export function checkSelected(
  dir: string,
  requested: string,
  files: string[],
  expected: string[],
) {
  assert.equal(requested, command, "command denied");
  const failed = files.filter((file, i) => {
    const text = read(dir, file, files);
    return text !== expected[i] || !checkFile(dir, file, text);
  });
  return { passed: !failed.length, failed };
}
export function repository(
  root: string,
  repo: string,
  paths: string[],
  request: string,
): Work {
  const files = approved(paths),
    edits = parseEdits(request, files);
  const { revision, original, localBase } = importBlobs(root, repo, files);
  const expected = edits.map((e, i) => replaceLiteral(original[i], e));
  const facts = edits.map(({ file, find }, i) => ({
    cite:
      file +
      ":" +
      original[i].slice(0, original[i].indexOf(find)).split("\n").length,
    digest: hash(original[i]),
  }));
  return {
    task: "change-" + hash(revision + request),
    files,
    targets: files,
    command,
    revision,
    instruction: (file) => ({ replacement: edits[files.indexOf(file)] }),
    apply(dir, owner, change) {
      const i = files.indexOf(owner);
      assert(i >= 0, "unapproved owner");
      assert.deepEqual(change, edits[i], "unauthorised edit");
      read(dir, owner, files);
      writeFileSync(join(dir, owner), expected[i]);
    },
    inspect: (dir, base) => snapshot(dir, base, files, localBase),
    check: (dir, requested) => checkSelected(dir, requested, files, expected),
    integrate(dir, file, content) {
      const i = files.indexOf(file);
      assert(i >= 0 && content === expected[i], "unapproved candidate");
      read(dir, file, files);
      writeFileSync(join(dir, file), content);
    },
    review: { edits, original },
    async explore(c, count) {
      const n = Math.max(files.length, count);
      for (let i = 0; i < n; i++)
        await c.authorise(
          "explorer" + i,
          grant("flash", "blob:" + facts[i % files.length].digest),
        );
      const reports = await Promise.all(
        Array.from({ length: n }, async (_, i) => {
          const index = i % files.length;
          const answer = await c.ask("explorer" + i, "explore/" + i, {
            action: "inspect",
            edit: edits[index],
            text: original[index],
            focus: i === 0 ? "location" : "impact",
          });
          const report = JSON.parse(answer.text);
          assert.deepEqual(report.fact, facts[index]);
          assert(report.excerpt === edits[index].find);
          return report;
        }),
      );
      const summary = await c.ask("sol", "brief", {
        action: "summarise",
        reports,
      });
      const brief = {
        citations: reports.map((r) => r.fact.cite),
        uncertain: "runtime effects unverified",
      };
      assert(Buffer.byteLength(summary.text) <= 768);
      assert.deepEqual(JSON.parse(summary.text), brief);
      await c.decision("resolve", { brief, criteria: c.current().criteria });
    },
  };
}
