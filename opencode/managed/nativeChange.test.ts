import assert from "node:assert/strict";
import test from "node:test";
import { NativeChange, type Turn } from "./nativeChange.js";
import { Store } from "./control.js";
import { hash } from "./project.js";
import type { Result } from "./gates.js";
import { digest } from "./candidate.js";

function fixture(count = 2) {
  const store = new Store(":memory:");
  const base = "b".repeat(40),
    files = {
      "package.json": "{}",
      "package-lock.json": "{}",
      "tsconfig.json": "{}",
      "src/index.ts": "old",
    };
  const tree = { base, files, digest: digest(base, files) };
  const turn: Turn = {
    workspace: "private",
    session: "ses_primary",
    message: "msg_turn",
    primary: "openai/gpt-6.2-sol",
    variant: "medium",
    generation: "instance/reload",
    project: "import-audit",
    revision: base,
  };
  let active = { ...turn };
  const reconnect = () => new NativeChange(store, turn, tree, () => active);
  const c = reconnect();
  const brief = {
    sol: "ses_coordinator",
    summary: "Count runtime imports",
    dissent: "No dissent",
    references: ["pod-a", "pod-b", "pod-c"].slice(0, count),
  };
  assert.throws(
    () => c.authorize(turn.session, "developer", "early", "early"),
    /Sol summary/,
  );
  assert.throws(() => c.explored(["same", "same"], brief));
  assert.throws(() =>
    c.explored(brief.references, { ...brief, sol: turn.session }),
  );
  c.explored(brief.references, brief);
  assert.throws(() => c.authorize(brief.sol, "developer", "self", "self"));
  const staff = (role: "developer" | "reviewer" | "tester", slot: string) =>
    c.authorize(turn.session, role, slot, "call-" + slot);
  const tester = staff("tester", "test"),
    reviewer = staff("reviewer", "review");
  const dev = staff("developer", "dev");
  const submit = (key: string, slot = "dev", worker = dev) => {
    const attempt = c.attempt(turn.session, key, slot);
    assert.equal(c.attempt(turn.session, key, slot), attempt);
    const edits = [{ path: "src/index.ts", before: hash("old"), after: key }];
    assert.throws(() => c.candidate(reviewer, attempt, edits));
    const next = c.candidate(worker, attempt, edits);
    assert.deepEqual(c.candidate(worker, attempt, edits), next);
    const logHash = hash("output-" + key);
    const result: Result = {
      task: c.task,
      attempt,
      revision: next.digest,
      outcome: "pass",
      issues: [],
      next: "verify",
      evidence: [logHash],
    };
    const tests = { logHash, typecheck: 0, build: 0, tests: 0 };
    const check = (fail = false) => {
      const review: Result = {
        ...result,
        evidence: [hash(JSON.stringify(edits))],
        ...(fail
          ? { outcome: "fail", issues: ["Misses type-only imports"] }
          : {}),
      };
      assert.throws(() =>
        c.checked("test", tester, result, { ...tests, tests: 1 }),
      );
      assert.throws(() => c.checked("review", tester, review));
      c.checked("test", tester, result, tests);
      assert.throws(() => c.feedback(attempt, brief), /Both verdicts/);
      c.checked("review", reviewer, review);
      const references = [review, result].map((x) => hash(JSON.stringify(x)));
      assert.throws(() =>
        c.feedback(attempt, { ...brief, sol: "new", references }),
      );
      c.feedback(attempt, {
        ...brief,
        references,
        dissent: fail ? "Review found a problem" : "None",
      });
    };
    return { attempt, next, check, result, tests };
  };
  return {
    c,
    turn,
    store,
    staff,
    submit,
    reconnect,
    tester,
    change: (p: Partial<Turn>) => {
      active = { ...turn, ...p };
    },
  };
}
test("Sol remains separate as primary, dissent blocks acceptance and correction needs fresh matching verdicts", () => {
  const { c, turn, store, submit, reconnect, tester } = fixture();
  const first = submit("initial");
  assert.throws(
    () => c.decide(turn.session, first.attempt, "accept", "Too early"),
    /Sol summary/,
  );
  first.check(true);
  assert.throws(
    () => c.decide(turn.session, first.attempt, "accept", "Ignore dissent"),
    /failed checks/,
  );
  assert.throws(() => c.decide(tester, first.attempt, "correct", "Change it"));
  c.decide(turn.session, first.attempt, "correct", "Exclude type-only imports");
  const second = submit("corrected");
  assert.throws(
    () => c.checked("test", tester, first.result, first.tests),
    /Stale attempt/,
  );
  assert.throws(() =>
    c.checked(
      "test",
      tester,
      { ...first.result, attempt: second.attempt },
      first.tests,
    ),
  );
  assert.throws(() => c.accepted());
  second.check();
  reconnect().decide(
    turn.session,
    second.attempt,
    "accept",
    "All checks and review passed",
  );
  assert.equal(reconnect().accepted().digest, second.next.digest);
  assert.throws(() => submit("again"), /task closed/);
  assert(!store.one("SELECT 1 FROM workers WHERE role='astra'"));
  store.db.close();
});
test("cancellation, model and generation changes, workspace drift and stale turns block pending results", () => {
  const { c, change, store, submit, turn } = fixture(3);
  const first = submit("change");
  for (const k of Object.keys(turn)) {
    change({ [k]: "changed" });
    assert.throws(() => first.check(), /Turn, readiness or model changed/);
  }
  change({});
  c.cancel();
  assert.throws(() => first.check(), /task closed/);
  store.db.close();
});
test("three developer sessions with two corrections each, no direct fallback", () => {
  const { c, store, turn, submit, staff } = fixture(3);
  for (let i = 0; i < 3; i++) {
    const slot = i ? "dev-" + i : "dev",
      worker = i ? staff("developer", slot) : c.worker(slot).id;
    for (let j = 0; j < 3; j++) {
      const step = submit("proposal-" + i + "-" + j, slot, worker);
      step.check(true);
      c.decide(
        turn.session,
        step.attempt,
        "correct",
        "Handle type-only specifiers",
      );
    }
    assert.throws(
      () => c.attempt(turn.session, "excess", slot),
      /attempt limit/,
    );
  }
  assert.throws(() => staff("developer", "fourth"), /developer limit/);
  assert.equal(store.all("SELECT * FROM attempts").length, 9);
  assert.throws(() => c.accepted());
  store.db.close();
});
