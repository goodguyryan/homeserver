import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { drained } from "./drain.mjs";

test("drain only an idle, verified pool and retain historical liabilities", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE switch(id,enabled);
    CREATE TABLE inference_policy(singleton,state);
    CREATE TABLE liability(outcome);
    CREATE TABLE tasks(task,state);
    CREATE TABLE native_runs(task);
    CREATE TABLE development(state);
    CREATE TABLE provider_queue(state);
    CREATE TABLE leases(released);
    CREATE TABLE jobs(finished);
    INSERT INTO switch VALUES(1,1);
    INSERT INTO inference_policy VALUES(1,'paused');
    INSERT INTO liability VALUES('uncertain');
    INSERT INTO native_runs VALUES('a');
  `);
  const state = () =>
    db.prepare("SELECT enabled,state FROM switch,inference_policy").get();
  for (const [table, fields] of Object.entries({
    tasks: "'a','open'",
    development: "'queued'",
    provider_queue: "'sending'",
    leases: "NULL",
    jobs: "NULL",
  })) {
    db.exec("INSERT INTO " + table + " VALUES(" + fields + ")");
    assert.throws(() => drained(db, true), /Active/);
    assert.equal(state().enabled, 1);
    assert.equal(state().state, "paused");
    db.exec("DELETE FROM " + table);
  }
  db.exec(
    "CREATE TABLE change_ticket(task); INSERT INTO change_ticket VALUES('b'); INSERT INTO tasks VALUES('b','open')",
  );
  assert.throws(() => drained(db, true), /Active delegated/);
  db.exec("UPDATE tasks SET state='cancelled'");
  for (const mode of ["disabled", "owner", "ready"]) {
    db.prepare("UPDATE inference_policy SET state=?").run(mode);
    assert.throws(() => drained(db, true));
    assert.equal(state().state, mode);
  }
  db.exec("UPDATE inference_policy SET state='paused'");
  assert.throws(() => drained(db, false));
  assert.equal(drained(db, true).uncertain, 1);
  assert.equal(drained(db, false).uncertain, 1);
  assert.equal(state().enabled, 0);
  assert.equal(state().state, "suspended");
});
