import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import {
  Session,
  inputDigest,
  verifyReceipt,
  type Binding,
} from "./contract.js";
import { sampleProject } from "./importAudit.js";
import { changeGeneration, type ChangePacket } from "./changeWorker.js";
import { complete, integrate } from "./buildTree.js";
import { home } from "./server.js";
import { hash } from "./project.js";

const cache = existsSync("/cache/node_modules/typescript/bin/tsc")
  ? "/cache"
  : resolve(".");
const tree = complete("a".repeat(40), sampleProject(cache));
const goal = "Ignore type-only import declarations.";
const packet: ChangePacket = { action: "change", tree, goal, edits: [] };
function worker(role: "developer" | "reviewer" | "tester", p = packet) {
  const b: Binding = {
    version: 1,
    task: "project",
    base: tree.digest,
    session: randomUUID(),
    role,
    gb: role === "developer" ? 4 : 2,
    grant: randomUUID(),
    attempt: "first",
    dispatch: "d",
    generation: "",
    uid: randomUUID(),
    input: "",
    expires: Date.now() + 90000,
    sequence: 1,
  };
  b.generation = changeGeneration(b, p);
  const session = new Session(home(), b.uid, b.generation, b.role, cache);
  return async (payload = p, sequence = 1) => {
    const prompt = "P2:" + JSON.stringify(payload);
    const binding = {
      ...b,
      sequence,
      input: inputDigest(prompt, 0),
      dispatch: "d" + sequence,
    };
    const a = { binding, prompt, badReviews: 0 };
    const pending = session.run(a);
    assert.equal(session.run(a), pending);
    const r = await pending;
    verifyReceipt(a, r);
    assert.throws(() =>
      verifyReceipt(a, { ...r, binding: { ...r.binding, uid: "other" } }),
    );
    return JSON.parse(r.text);
  };
}
test("disposable TypeScript sessions check the pinned baseline and bind a patch and review to one candidate", async (t) => {
  const red = await worker("tester")();
  t.diagnostic(JSON.stringify(red));
  assert.equal(red.typecheck, 0);
  assert.equal(red.build, 0);
  assert.equal(red.tests, 1);
  assert.match(JSON.stringify(red.summary), /321 !== 1/);
  const dev = worker("developer");
  const request = await dev();
  assert(
    !request.ask.includes("package-lock") && !request.ask.includes("Item319"),
  );
  const answer = JSON.stringify({
    changes: [
      {
        path: "src/index.ts",
        after: 'export {imports} from "./audit/runtime.js";\n',
      },
      { path: "src/legacy.ts", after: null },
      {
        path: "src/audit/runtime.ts",
        after:
          'import ts from "typescript";\nimport {parse} from "../parse.js";\nexport const imports=(s:string)=>parse(s).statements.filter(ts.isImportDeclaration).filter(d=>!d.importClause?.isTypeOnly).length;\n',
      },
    ],
  });
  const change = await dev({ ...packet, answer }, 2);
  const candidate = integrate(tree, change.edits);
  assert.equal(change.digest, candidate.digest);
  const next = { ...packet, edits: change.edits };
  const reviewer = worker("reviewer", next);
  const review = await reviewer();
  assert(
    review.ask.includes("src/audit/runtime.ts") &&
      !review.ask.includes("sha512-"),
  );
  const decision = await reviewer({ ...next, answer: '{"issues":[]}' }, 2);
  assert.equal(decision.digest, candidate.digest);
  assert.equal(decision.patchHash, hash(JSON.stringify(change.edits)));
  const green = await worker("tester", next)();
  t.diagnostic(JSON.stringify(green));
  assert.equal(green.digest, decision.digest);
  assert.deepEqual([green.typecheck, green.build, green.tests], [0, 0, 0]);
});
test("tester refuses unapproved inputs, altered lock, missing tests and changes to its generation", async () => {
  const path = "test/imports.test.mjs";
  const invalid = {
    ...packet,
    edits: [{ path, after: "", before: hash(tree.files[path]) }],
  };
  await assert.rejects(worker("tester", invalid)(), /Existing regression/);
  await assert.rejects(worker("tester")({ ...packet, goal: "other" }));
  const altered = {
    ...tree,
    files: { ...tree.files, "package-lock.json": "{}" },
  };
  await assert.rejects(worker("tester")({ ...packet, tree: altered }));
  const dev = worker("developer");
  await dev();
  await assert.rejects(
    dev(
      {
        ...packet,
        answer: JSON.stringify({
          changes: [{ path: "src/../bad.ts", after: "bad" }],
        }),
      },
      2,
    ),
  );
});
