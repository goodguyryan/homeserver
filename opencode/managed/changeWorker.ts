import assert from "node:assert/strict";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { hash } from "./project.js";
import { complete, integrate, type BuildTree, type Edit } from "./buildTree.js";
import { clean } from "./snapshot.js";
import type { Binding } from "./contract.js";

export type ChangePacket = {
  action: "change";
  tree: BuildTree;
  edits: Edit[];
  goal: string;
  answer?: string;
};
type Identity = Pick<Binding, "task" | "session" | "grant" | "role" | "base">;
export function changeGeneration(b: Identity, p: ChangePacket) {
  assert(p.action === "change" && b.base === p.tree.digest);
  return (
    "c-" +
    hash(
      JSON.stringify([
        b.task,
        b.session,
        b.grant,
        b.role,
        b.base,
        b.role === "developer" ? null : [p.goal, p.edits],
      ]),
    ).slice(0, 58)
  );
}

const packages = ["typescript", "@types/node", "undici-types"];
function checkTree(p: ChangePacket) {
  assert.equal(complete(p.tree.base, p.tree.files).digest, p.tree.digest);
  assert(
    Array.isArray(p.edits) &&
      typeof p.goal === "string" &&
      p.goal.trim() &&
      p.goal.length <= 3000 &&
      clean(p.goal),
  );
  for (const e of p.edits)
    assert(
      /^(src\/.+\.ts|test\/.+\.test\.mjs)$/.test(e.path),
      "Outside implementation and test scope",
    );
  const tree = p.edits.length ? integrate(p.tree, p.edits) : p.tree;
  for (const [path, code] of Object.entries(p.tree.files)) {
    if (path.startsWith("test/"))
      assert(tree.files[path]?.startsWith(code), "Existing regression removed");
  }
  return tree;
}

function visible(tree: BuildTree) {
  const files = Object.fromEntries(
    Object.entries(tree.files).filter(
      ([name, code]) =>
        /^(?:src\/.*\.ts|test\/.*\.test\.mjs|tsconfig\.json|package\.json)$/.test(
          name,
        ) && clean(code),
    ),
  );
  assert(
    Buffer.byteLength(JSON.stringify(files)) <= 24000,
    "Implementation exceeds model context",
  );
  return files;
}
export function modelStep(role: string, p: ChangePacket) {
  const current = checkTree(p);
  assert(role === "developer" || role === "reviewer");
  const instruction =
    role === "developer"
      ? 'Return {"changes":[{"path":"src/example.ts","after":"full new text"}]}. Only changed paths. Use null to delete. Edit src/**/*.ts or add tests under test/*.test.mjs. Preserve existing test text. No delegation or commands.'
      : 'Review the original and proposed implementation against the goal. Return {"issues":["specific blocking issue"]} or {"issues":[]} when satisfied. Do not implement changes.';
  if (!p.answer) {
    const ask = JSON.stringify({
      instruction,
      goal: p.goal,
      files: visible(current),
      original: role === "reviewer" ? visible(p.tree) : undefined,
    });
    assert(Buffer.byteLength(ask) <= 60000);
    return { ask };
  }
  assert(typeof p.answer === "string" && Buffer.byteLength(p.answer) <= 16384);
  const answer = JSON.parse(p.answer);
  if (role === "reviewer") {
    assert.deepEqual(Object.keys(answer), ["issues"]);
    const issues: unknown[] = answer.issues;
    assert(
      Array.isArray(issues) &&
        issues.length <= 6 &&
        issues.every(
          (x) =>
            typeof x === "string" && x.trim() && x.length <= 300 && clean(x),
        ),
    );
    return {
      digest: current.digest,
      issues,
      patchHash: hash(JSON.stringify(p.edits)),
    };
  }
  assert.deepEqual(Object.keys(answer), ["changes"]);
  assert(Array.isArray(answer.changes) && answer.changes.length > 0);
  const changes = answer.changes.map(
    (e: { path: string; after: string | null }) => {
      assert.deepEqual(Object.keys(e).sort(), ["after", "path"]);
      assert(
        typeof e.path === "string" &&
          /^(src\/.+\.ts|test\/.+\.test\.mjs)$/.test(e.path),
      );
      return {
        ...e,
        before: Object.hasOwn(current.files, e.path)
          ? hash(current.files[e.path])
          : null,
      };
    },
  );
  const next = integrate(current, changes);
  const edits: Edit[] = [];
  for (const name of new Set([
    ...Object.keys(p.tree.files),
    ...Object.keys(next.files),
  ])) {
    if (next.files[name] === p.tree.files[name]) continue;
    edits.push({
      path: name,
      before: Object.hasOwn(p.tree.files, name)
        ? hash(p.tree.files[name])
        : null,
      after: next.files[name] ?? null,
    });
  }
  assert(edits.length && Buffer.byteLength(JSON.stringify(edits)) <= 65536);
  assert.equal(checkTree({ ...p, edits }).digest, next.digest);
  return { digest: next.digest, edits };
}

// No project-selected command, npm lifecycle, registry access or installation.
// Only tester sessions receive this capability from the disposable worker entrypoint.
function testProject(root: string, cache: string, tree: BuildTree) {
  const manifest = JSON.parse(tree.files["package.json"]);
  const lock = JSON.parse(tree.files["package-lock.json"]);
  const pinned = JSON.parse(
    readFileSync(join(cache, "package-lock.json"), "utf8"),
  ).packages;
  const deps = Object.fromEntries(
    packages.map((name) => {
      const key = "node_modules/" + name;
      assert(
        pinned[key]?.integrity &&
          JSON.parse(readFileSync(join(cache, key, "package.json"), "utf8"))
            .version === pinned[key].version,
        "Cache mismatch",
      );
      return [key, pinned[key]];
    }),
  );
  assert.deepEqual(
    manifest,
    {
      name: "import-audit",
      version: "1.0.0",
      type: "module",
      devDependencies: { "@types/node": "22.15.30", typescript: "5.9.3" },
    },
    "Unapproved package manifest",
  );
  assert.deepEqual(
    lock,
    {
      name: manifest.name,
      version: manifest.version,
      lockfileVersion: 3,
      requires: true,
      packages: { "": manifest, ...deps },
    },
    "Unapproved dependency lock",
  );
  assert.deepEqual(
    JSON.parse(tree.files["tsconfig.json"]),
    {
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        outDir: "dist",
        strict: true,
        skipLibCheck: true,
      },
      include: ["src"],
    },
    "Unapproved compiler configuration",
  );
  const tests = Object.keys(tree.files).filter((p) =>
    /^test\/.+\.test\.mjs$/.test(p),
  );
  assert(
    tests.includes("test/imports.test.mjs") && tests.length <= 10,
    "Missing regression or excessive tests",
  );
  const cwd = mkdtempSync(join(root, "check-"));
  for (const [path, data] of Object.entries(tree.files)) {
    const file = join(cwd, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data, { flag: "wx" });
  }
  const allowed: string[] = [];
  for (const name of packages) {
    const target = resolve(cache, "node_modules", name);
    const link = join(cwd, "node_modules", name);
    mkdirSync(dirname(link), { recursive: true });
    if (process.platform === "win32") cpSync(target, link, { recursive: true });
    else symlinkSync(target, link, "dir");
    allowed.push("--allow-fs-read=" + target);
  }
  const logs: string[] = [];
  const run = (args: string[]) => {
    const result = spawnSync(process.execPath, args, {
      cwd,
      windowsHide: true,
      encoding: "utf8",
      timeout: 15000,
      killSignal: "SIGKILL",
      maxBuffer: 192 * 1024,
      env: {
        SystemRoot: process.env.SystemRoot,
        HOME: cwd,
        TMPDIR: cwd,
        TEMP: cwd,
        TMP: cwd,
        NO_COLOR: "1",
      },
    });
    logs.push(result.stdout ?? "", result.stderr ?? "");
    return result.status ?? -1;
  };
  const compiler = join(cache, "node_modules/typescript/bin/tsc");
  const typecheck = run([compiler, "--noEmit"]);
  const build = run([compiler]);
  const status =
    build === 0
      ? run([
          "--permission",
          "--allow-fs-read=" + cwd,
          ...allowed,
          "--test",
          "--experimental-test-isolation=none",
          ...tests,
        ])
      : -1;
  const log = logs.join("\n");
  const summary = log
    .split(/\r?\n/)
    .filter(
      (line) =>
        /^\s*(?:\d+ !== \d+|(?:src|test)\/[\w./-]+\(\d+,\d+\): error TS\d+:|# (?:pass|fail) \d+$)/.test(
          line,
        ) && clean(line),
    )
    .slice(0, 6)
    .map((x) => x.trim().slice(0, 190));
  return {
    digest: tree.digest,
    typecheck,
    build,
    tests: status,
    logHash: hash(log),
    summary,
  };
}

export function changeStep(
  b: Binding,
  p: ChangePacket,
  dir: string,
  cache: string,
) {
  assert(
    b.generation === changeGeneration(b, p) &&
      b.gb === (b.role === "developer" ? 4 : 2),
  );
  if (b.role === "tester") {
    assert(b.sequence === 1 && p.answer === undefined);
    return testProject(dir, cache, checkTree(p));
  }
  assert(
    b.sequence <= (b.role === "developer" ? 6 : 2) &&
      (b.sequence % 2 === 1 ? p.answer === undefined : !!p.answer),
  );
  return modelStep(b.role, p);
}

export function verifyStep(
  b: Binding,
  p: ChangePacket,
  result: ReturnType<typeof testProject>,
) {
  assert(b.generation === changeGeneration(b, p));
  if (b.role !== "tester") {
    assert.deepEqual(result, modelStep(b.role, p));
    return;
  }
  assert.equal(result.digest, checkTree(p).digest);
  assert(
    b.sequence === 1 &&
      [result.typecheck, result.build, result.tests].every(Number.isInteger) &&
      /^[a-f0-9]{64}$/.test(result.logHash),
  );
  assert(
    Array.isArray(result.summary) &&
      result.summary.length <= 6 &&
      result.summary.every(
        (x) => typeof x === "string" && x.length <= 190 && clean(x),
      ),
  );
}
