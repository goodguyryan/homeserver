import assert from "node:assert/strict";
import { Control, type TaskState, uid } from "./control.js";
import { snapshot, type Inspect } from "./project.js";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
export type Result = {
  task: string;
  attempt: string;
  revision: string;
  outcome: "pass" | "fail";
  evidence: string[];
  issues: string[];
  next: string;
};
export function validate(
  r: Result,
  task: string,
  attempt: string,
  revision: string,
  refs: string[],
) {
  assert(
    r.task === task &&
      r.attempt === attempt &&
      r.revision === revision &&
      refs.length > 0,
    "identity",
  );
  assert.deepEqual(r.evidence, refs, "evidence");
  assert(
    ["pass", "fail"].includes(r.outcome) &&
      Array.isArray(r.issues) &&
      r.issues.every((x) => typeof x === "string" && x.trim()) &&
      (r.outcome === "pass") === (r.issues.length === 0) &&
      typeof r.next === "string" &&
      r.next.trim() &&
      JSON.stringify(r).length <= 1024,
    "invalid verdict",
  );
  return r;
}
export function begin(c: TaskState, key: string, slot: string) {
  const db = c.store,
    w = c.worker(slot);
  return db.tx(() => {
    c.open();
    assert(w.role === "developer");
    const old = db.one(
      "SELECT * FROM attempts WHERE task=? AND key=?",
      c.task,
      key,
    );
    if (old) {
      assert(old.worker === w.id);
      return String(old.id);
    }
    const rows = db.all(
      "SELECT * FROM attempts WHERE task=? ORDER BY number",
      c.task,
    );
    const own = rows.filter((r) => r.worker === w.id);
    assert(
      rows.length < 9 &&
        own.length < 3 &&
        new Set([...rows.map((r) => r.worker), w.id]).size <= 3,
      "attempt limit",
    );
    assert(
      !own.length || own.at(-1)?.state === "failed",
      "correction requires failure",
    );
    const id = uid("attempt");
    db.run(
      "INSERT INTO attempts VALUES(?,?,?,?,?,'active',NULL)",
      c.task,
      key,
      id,
      w.id,
      rows.length + 1,
    );
    return id;
  });
}
export function integrate(c: TaskState, digest: string) {
  c.store.tx(() => {
    c.open();
    if (c.current().digest !== digest) {
      c.store.run("DELETE FROM verdicts WHERE task=?", c.task);
      c.store.run("UPDATE tasks SET digest=? WHERE task=?", digest, c.task);
    }
  });
}
export function record(
  c: TaskState,
  role: "tester" | "reviewer",
  r: Result,
  refs: string[],
  attempt: string,
  slot: string = role,
) {
  const db = c.store;
  db.tx(() => {
    c.open();
    validate(r, c.task, attempt, String(c.current().digest), refs);
    const w = c.worker(slot);
    assert(w.role === role);
    const old = db.one(
      "SELECT result FROM verdicts WHERE task=? AND digest=? AND attempt=? AND role=?",
      c.task,
      r.revision,
      attempt,
      role,
    );
    if (old) {
      assert.equal(old.result, JSON.stringify(r));
      return;
    }
    db.run(
      "INSERT INTO verdicts VALUES(?,?,?,?,?,?)",
      c.task,
      r.revision,
      attempt,
      role,
      w.id,
      JSON.stringify(r),
    );
  });
}
export function gates(c: TaskState, digest: string, attempt: string) {
  c.open();
  assert.equal(c.current().digest, digest, "stale candidate");
  const rows = c.store.all(
    "SELECT * FROM verdicts WHERE task=? AND digest=? AND attempt=?",
    c.task,
    digest,
    attempt,
  );
  assert.deepEqual(
    rows.map((r) => r.role).sort(),
    ["reviewer", "tester"],
    "missing checks",
  );
  assert(
    rows[0].worker !== rows[1].worker &&
      rows.every((r) => JSON.parse(String(r.result)).outcome === "pass"),
    "failed checks",
  );
  const run = c.store.one(
    "SELECT outcome FROM runs WHERE task=? AND attempt=? AND digest=?",
    c.task,
    attempt,
    digest,
  );
  assert(
    run?.outcome && JSON.parse(String(run.outcome)).passed === true,
    "missing test execution",
  );
  const attempts = c.store.all("SELECT * FROM attempts WHERE task=?", c.task);
  assert(attempts.length > 0, "delegated implementation required");
  if (attempt === "exception") {
    assert(
      attempts.length === 9 && attempts.every((a) => a.state === "failed"),
      "delegation not exhausted",
    );
    assert(
      c.store.one(
        "SELECT 1 FROM turns WHERE task=? AND key='decision/direct' AND state='done' AND worker=?",
        c.task,
        c.worker("astra").id,
      ),
    );
  } else {
    for (const id of attempt.split("+"))
      assert(
        attempts.some((a) => a.id === id && a.state === "active"),
        "wrong implementation attempt",
      );
  }
  return rows.map((r) => JSON.parse(String(r.result)) as Result);
}
export async function accept(
  c: Control,
  dir: string,
  attempt: string,
  inspect: Inspect = snapshot,
) {
  const base = String(c.current().base);
  const { digest, diff } = inspect(dir, base);
  const checks = gates(c, digest, attempt);
  const receipt = await c.decision("accept/" + attempt, {
    digest,
    attempt,
    checks,
    criteria: c.current().criteria,
  });
  c.store.tx(() => {
    assert.equal(
      inspect(dir, base).digest,
      digest,
      "changed after Astra decision",
    );
    assert.deepEqual(gates(c, digest, attempt), checks);
    assert(
      c.store.one(
        "SELECT 1 FROM turns WHERE reply=? AND worker=?",
        receipt,
        c.worker("astra").id,
      ),
    );
    for (const id of attempt.split("+"))
      c.store.run(
        "UPDATE attempts SET state='passed' WHERE task=? AND id=?",
        c.task,
        id,
      );
    c.store.run(
      "UPDATE attempts SET state='retired' WHERE task=? AND state='active'",
      c.task,
    );
    c.store.run("UPDATE tasks SET state='accepted' WHERE task=?", c.task);
  });
  return { digest, diff };
}
export function publishLocal(
  root: string,
  c: Control,
  dir: string,
  inspect: Inspect = snapshot,
  command = "check-ports",
) {
  assert.equal(c.current().state, "accepted");
  const { digest, diff } = inspect(dir, String(c.current().base));
  assert.equal(c.current().digest, digest);
  const selected = command === "check-selected";
  const changed = diff
    .split("\n")
    .filter((line) => line.startsWith("+++ b/"))
    .map((line) => line.slice(6));
  const title = selected
    ? "Update " + changed.join(", ")
    : String(c.current().criteria);
  writeFileSync(join(root, "candidate.diff"), diff);
  writeFileSync(
    join(root, "PR.md"),
    [
      "# " + title,
      "Draft only. Human review and merge required.",
      "Base " + c.current().base,
      "SHA-256 " + digest,
      selected
        ? "Verified the requested replacements against the committed files. Checked JSON parsing and JavaScript syntax where applicable. Project code was not executed."
        : "Verified both port files with check-ports.",
      "The independent reviewer and Astra approved this exact snapshot in the offline workflow.",
      "Scripted offline providers. No publication.",
    ].join("\n\n") + "\n",
  );
  return { digest, diff, root };
}
