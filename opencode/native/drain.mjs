// Executed in the controller. Never cancel a task or clear a stronger stop.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

export function drained(db, pause, onIdle) {
  db.exec("PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
  try {
    const one = (query) => db.prepare(query).get();
    const counts = {};
    for (const [key, filter] of Object.entries({
      leases: "leases WHERE released IS NULL",
      sends: "provider_queue WHERE state IN ('queued','sending')",
      jobs: "jobs WHERE finished IS NULL",
      investigations: "native_runs JOIN tasks USING(task) WHERE state='open'",
      changes: "development WHERE state IN ('queued','running')",
      ...(one(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='change_ticket'",
      )
        ? {
            delegated:
              "change_ticket JOIN tasks USING(task) WHERE state='open'",
          }
        : {}),
    })) {
      counts[key] = one("SELECT count(*) n FROM " + filter).n;
      assert.equal(counts[key], 0, "Active " + key + ". Wait and reconcile.");
    }
    const policy = one(
      "SELECT state FROM inference_policy WHERE singleton=1",
    ).state;
    const enabled = one("SELECT enabled FROM switch WHERE id=1").enabled;
    if (pause) {
      assert(
        ["paused", "suspended"].includes(policy),
        "Preserve current policy",
      );
      db.exec(
        "UPDATE inference_policy SET state='suspended' WHERE singleton=1 AND state='paused'; UPDATE switch SET enabled=0 WHERE id=1",
      );
    } else {
      assert(
        policy === "suspended" && enabled === 0,
        "Admission must be suspended",
      );
    }
    const uncertain = one(
      "SELECT count(*) n FROM liability WHERE outcome='uncertain'",
    ).n;
    onIdle?.();
    db.exec("COMMIT");
    return { counts, previous: { enabled, policy }, uncertain };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function check(pause) {
  const db = new DatabaseSync("/state/tasks.db");
  try {
    console.log("DRAINED", JSON.stringify(drained(db, pause)));
  } finally {
    db.close();
  }
}
