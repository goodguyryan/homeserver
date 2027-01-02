import assert from "node:assert/strict";
import { hash } from "./project.js";
import { complete, integrate, type BuildTree, type Edit } from "./buildTree.js";
import { clean, safe } from "./snapshot.js";
import {
  testProject,
  checkNames,
  recipeFor,
  type Check,
  type Recipe,
} from "./projectChecks.js";
import type { Binding } from "./contract.js";

export type ChangePacket = {
  action: "change";
  tree: BuildTree;
  edits: Edit[];
  goal: string;
  recipe?: Recipe;
  observation?: string;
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
        p.recipe,
        b.role === "developer" ? null : [p.goal, p.edits],
      ]),
    ).slice(0, 58)
  );
}
function checkTree(p: ChangePacket) {
  assert.equal(complete(p.tree.base, p.tree.files).digest, p.tree.digest);
  assert(
    Array.isArray(p.edits) &&
      typeof p.goal === "string" &&
      p.goal.trim() &&
      p.goal.length <= 3000 &&
      clean(p.goal),
  );
  const tree = p.edits.length ? integrate(p.tree, p.edits) : p.tree;
  for (const e of p.edits) {
    assert(exposed(e.path), "Outside editable scope");
    if (
      /(?:^|\/)tests?\/|\.(?:test|spec)\./i.test(e.path) &&
      Object.hasOwn(p.tree.files, e.path)
    )
      assert(
        tree.files[e.path]?.startsWith(p.tree.files[e.path]),
        "Existing regression removed",
      );
  }
  return tree;
}
const exposed = (name: string) =>
  safe(name) && !/(^|\/)package-lock\.json$/.test(name);
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
function context(tree: BuildTree, goal: string, priority: string[]) {
  const files: Record<string, string> = {};
  const words = [
    ...new Set(goal.toLowerCase().match(/[\w.-]{4,}/g) ?? []),
  ].slice(0, 24);
  const score = (n: string) => {
    const lower = tree.files[n].toLowerCase();
    return words.reduce(
      (s, w) =>
        s + (n.toLowerCase().includes(w) ? 50 : lower.includes(w) ? 1 : 0),
      0,
    );
  };
  const names = Object.keys(tree.files)
    .filter(exposed)
    .map((n) => ({ n, rank: score(n) }))
    .sort((a, b) => b.rank - a.rank)
    .map((x) => x.n);
  let room = 17000;
  for (const name of new Set([...priority, ...names])) {
    const code = tree.files[name];
    if (!code || !exposed(name)) continue;
    const cost = bytes([name, code]);
    if (cost <= room && cost <= 7500) {
      files[name] = code;
      room -= cost;
    }
  }
  return { files, paths: names.join("\n").slice(0, 5500) };
}
function diff(p: ChangePacket, current: BuildTree) {
  // Every modified line must fit in the independent review, even when a
  // complete file is too large. Common prefix/suffix are context only.
  return p.edits.map(({ path }) => {
    const a = p.tree.files[path]?.split("\n") ?? [],
      b = current.files[path]?.split("\n") ?? [];
    let i = 0,
      j = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    while (
      j < a.length - i &&
      j < b.length - i &&
      a[a.length - j - 1] === b[b.length - j - 1]
    )
      j++;
    return {
      path,
      line: i + 1,
      before: a.slice(Math.max(0, i - 3), a.length - Math.max(0, j - 3)),
      after: b.slice(Math.max(0, i - 3), b.length - Math.max(0, j - 3)),
    };
  });
}
function editsFor(base: BuildTree, next: BuildTree) {
  const edits: Edit[] = [];
  for (const name of new Set([
    ...Object.keys(base.files),
    ...Object.keys(next.files),
  ])) {
    if (next.files[name] === base.files[name]) continue;
    edits.push({
      path: name,
      before: Object.hasOwn(base.files, name) ? hash(base.files[name]) : null,
      after: next.files[name] ?? null,
    });
  }
  assert(edits.length && bytes(edits) <= 65536);
  return edits;
}
export function modelStep(role: string, p: ChangePacket) {
  const current = checkTree(p);
  assert(role === "developer" || role === "reviewer");
  const checks = Object.keys(recipeFor(current, p.recipe).checks);
  if (!p.answer) {
    const priority = p.edits.map((e) => e.path);
    const input = context(current, p.goal, priority);
    const instruction =
      role === "developer"
        ? 'Return one JSON object. Inspect via {"read":"path","line":1} or {"search":"literal"}. Edit with {"changes":[{"path":"file","after":"full text or null for deletion"}]} or use {"path":"file","find":"unique exact text","replace":"replacement"} inside changes. Preserve existing tests and locked inputs. Add "run":"tests" (or another named check) to changes to see results and iterate, or send {"run":"tests"} alone. Finish with {"submit":true} after staged changes or send changes without run to submit. Do not delegate. Use few steps.'
        : 'Independently review all changed hunks against the goal and report blocking issues. Return {"issues":["specific issue"]} or {"issues":[]}. No edits or delegation.';
    const request = {
      instruction,
      goal: p.goal,
      ...input,
      checks,
      observation: p.observation,
      ...(role === "reviewer"
        ? {
            digest: current.digest,
            hunks: diff(p, current),
            original: context(p.tree, p.goal, priority).files,
          }
        : {}),
    };
    let ask = JSON.stringify(request);
    if (role === "reviewer" && Buffer.byteLength(ask) > 60000)
      ask = JSON.stringify({ ...request, files: {}, original: {} });
    assert(Buffer.byteLength(ask) <= 60000, "Review exceeds model budget");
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
  if (answer.submit === true) {
    assert.deepEqual(Object.keys(answer), ["submit"]);
    assert(p.edits.length);
    return { digest: current.digest, edits: p.edits };
  }
  if (answer.read || answer.search) {
    let observation = "";
    if (answer.read) {
      assert(Object.keys(answer).every((k) => ["read", "line"].includes(k)));
      const start = (answer.line ?? 1) - 1;
      assert(
        Number.isSafeInteger(start) &&
          start >= 0 &&
          typeof answer.read === "string" &&
          exposed(answer.read) &&
          Object.hasOwn(current.files, answer.read),
      );
      observation = current.files[answer.read]
        .split("\n")
        .slice(start, start + 180)
        .map((s, i) => String(start + i + 1) + " " + s)
        .join("\n");
    } else {
      assert.deepEqual(Object.keys(answer), ["search"]);
      const term = answer.search;
      assert(typeof term === "string" && term.trim() && term.length <= 100);
      for (const [name, text] of Object.entries(current.files)) {
        if (!exposed(name)) continue;
        const lines = text.split("\n");
        for (let i = 0; i < lines.length && observation.length < 4000; i++)
          if (lines[i].toLowerCase().includes(term.toLowerCase()))
            observation +=
              name + ":" + (i + 1) + " " + lines[i].slice(0, 400) + "\n";
      }
    }
    return {
      observation: observation.slice(0, 4000) || "No matches",
      edits: p.edits,
      digest: current.digest,
    };
  }
  assert(Object.keys(answer).every((k) => ["changes", "run"].includes(k)));
  let next = current;
  if (answer.changes) {
    assert(Array.isArray(answer.changes) && answer.changes.length);
    const changes = answer.changes.map(
      (e: {
        path: string;
        after: string | null;
        find?: string;
        replace?: string;
      }) => {
        const { path } = e;
        assert(typeof path === "string" && exposed(path));
        const old = Object.hasOwn(current.files, path)
          ? current.files[path]
          : undefined;
        let after = e.after;
        if (e.find !== undefined) {
          assert.deepEqual(Object.keys(e).sort(), ["find", "path", "replace"]);
          assert(
            typeof e.find === "string" &&
              e.find &&
              typeof e.replace === "string" &&
              old !== undefined,
          );
          assert(
            old.indexOf(e.find) >= 0 &&
              old.indexOf(e.find) === old.lastIndexOf(e.find),
            "Replacement needs one match",
          );
          after = old.replace(e.find, () => e.replace!);
        } else assert.deepEqual(Object.keys(e).sort(), ["after", "path"]);
        return { path, after, before: old === undefined ? null : hash(old) };
      },
    );
    next = integrate(current, changes);
  }
  const edits = answer.changes ? editsFor(p.tree, next) : p.edits;
  assert.equal(checkTree({ ...p, edits }).digest, next.digest);
  if (answer.run !== undefined) {
    assert(typeof answer.run === "string" && checks.includes(answer.run));
    return { digest: next.digest, edits, run: answer.run as Check };
  }
  assert(answer.changes);
  return { digest: next.digest, edits };
}
export function changeStep(
  b: Binding,
  p: ChangePacket,
  dir: string,
  cache: string,
) {
  assert(b.generation === changeGeneration(b, p) && [2, 4].includes(b.gb));
  if (b.role === "tester") {
    assert(b.sequence === 1 && p.answer === undefined);
    return testProject(dir, cache, checkTree(p), p.recipe);
  }
  assert(
    b.sequence <= (b.role === "developer" ? 36 : 2) &&
      (b.sequence % 2 === 1 ? p.answer === undefined : !!p.answer),
  );
  const step = modelStep(b.role, p);
  if (step.run) {
    const result = testProject(
      dir,
      cache,
      checkTree({ ...p, edits: step.edits }),
      p.recipe,
      step.run,
    );
    return { ...step, result };
  }
  return step;
}
type Evidence = ReturnType<typeof testProject>;
function validateResult(result: Evidence, digest: string, commands: string[]) {
  assert.deepEqual(Object.keys(result).sort(), [
    "build",
    "commands",
    "digest",
    "logHash",
    "summary",
    "tests",
    "typecheck",
  ]);
  assert.deepEqual(result.commands, commands);
  assert.equal(result.digest, digest);
  assert(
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
export function verifyStep(
  b: Binding,
  p: ChangePacket,
  result: Evidence & { result?: Evidence },
) {
  assert(b.generation === changeGeneration(b, p));
  if (b.role !== "tester") {
    const expected = modelStep(b.role, p);
    if (expected.run) {
      const { result: check, ...step } = result;
      assert(check);
      assert.deepEqual(step, expected);
      validateResult(
        check,
        expected.digest,
        checkNames(p.tree, p.recipe, expected.run),
      );
    } else assert.deepEqual(result, expected);
    return;
  }
  assert(b.sequence === 1);
  const tree = checkTree(p);
  validateResult(result, tree.digest, checkNames(tree, p.recipe));
}
