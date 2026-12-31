import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { Runner, Worker } from "./runner.js";
import { model, type Role } from "./server.js";

export const uid = (prefix: string) =>
  prefix + "_" + randomUUID().replaceAll("-", "");
export class Store {
  readonly db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
 PRAGMA busy_timeout=5000;
 PRAGMA foreign_keys=ON;
 CREATE TABLE IF NOT EXISTS tasks(task TEXT PRIMARY KEY,base TEXT,criteria TEXT,effort TEXT,state TEXT DEFAULT 'open',digest TEXT);
 CREATE TABLE IF NOT EXISTS workers(task TEXT REFERENCES tasks,slot TEXT,id TEXT UNIQUE,role TEXT,model TEXT,scope TEXT,gb INTEGER,grant_id TEXT UNIQUE,receipt TEXT UNIQUE,state TEXT,PRIMARY KEY(task,slot));
 CREATE TABLE IF NOT EXISTS turns(task TEXT,key TEXT,worker TEXT REFERENCES workers(id),message TEXT UNIQUE,prompt TEXT,reply TEXT UNIQUE,result TEXT,state TEXT,PRIMARY KEY(task,key));
 CREATE TABLE IF NOT EXISTS mail(task TEXT,key TEXT,sender TEXT REFERENCES workers(id),recipient TEXT REFERENCES workers(id),body TEXT,PRIMARY KEY(task,key));
 CREATE TABLE IF NOT EXISTS attempts(task TEXT,key TEXT,id TEXT UNIQUE,worker TEXT REFERENCES workers(id),number INTEGER,state TEXT,summary TEXT,PRIMARY KEY(task,key),UNIQUE(task,number));
 CREATE TABLE IF NOT EXISTS runs(task TEXT,attempt TEXT,digest TEXT,outcome TEXT,PRIMARY KEY(task,attempt));
 CREATE TABLE IF NOT EXISTS verdicts(task TEXT,digest TEXT,attempt TEXT,role TEXT,worker TEXT REFERENCES workers(id),result TEXT,PRIMARY KEY(task,digest,attempt,role));
 `);
  }
  one(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).get(...args);
  }
  all(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).all(...args);
  }
  run(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).run(...args);
  }
  inTransaction = false;
  tx<T>(fn: () => T) {
    this.db.exec("BEGIN IMMEDIATE");
    this.inTransaction = true;
    try {
      const x = fn();
      this.db.exec("COMMIT");
      return x;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    } finally {
      this.inTransaction = false;
    }
  }
}
export type Grant = {
  role: Exclude<Role, "astra">;
  scope: string;
  gb: 2 | 4;
  model: string;
};
export function grant(role: Grant["role"], scope: string): Grant {
  const expected = model(role);
  return {
    role,
    scope,
    gb: role === "developer" ? 4 : 2,
    model: expected.providerID + "/" + expected.id,
  };
}
export class TaskState {
  constructor(
    readonly store: Store,
    readonly task: string,
    base: string,
    criteria: string,
    readonly effort = "high",
  ) {
    store.run(
      "INSERT OR IGNORE INTO tasks(task,base,criteria,effort) VALUES(?,?,?,?)",
      task,
      base,
      criteria,
      effort,
    );
    const row = this.current();
    assert(
      row.base === base && row.criteria === criteria && row.effort === effort,
      "task collision",
    );
  }
  current() {
    return this.store.one("SELECT * FROM tasks WHERE task=?", this.task)!;
  }
  open() {
    assert.equal(this.current().state, "open", "task closed");
  }
  worker(slot: string): Worker {
    const row = this.store.one(
      "SELECT * FROM workers WHERE task=? AND slot=?",
      this.task,
      slot,
    );
    assert(row?.state === "ready", "unauthorised session");
    return {
      id: String(row.id),
      role: row.role as Role,
      scope: String(row.scope),
      effort: this.effort,
    };
  }
}
export class Control extends TaskState {
  constructor(
    store: Store,
    private runner: Runner,
    task: string,
    base: string,
    criteria: string,
    effort = "high",
  ) {
    super(store, task, base, criteria, effort);
  }
  async bootstrap(existing?: string) {
    if (existing)
      await this.runner.status({
        id: existing,
        role: "astra",
        effort: this.effort,
      });
    return this.#start("astra", "astra", "authority", 2, null, existing);
  }
  async authorise(slot: string, g: Grant, issuer = "astra") {
    assert(
      issuer === "astra" && slot !== "astra" && String(g.role) !== "astra",
      "Astra only",
    );
    assert(
      ["flash", "developer", "reviewer", "tester", "sol"].includes(g.role),
    );
    if (g.role === "flash")
      assert(
        ["README.md", "config.json"].includes(g.scope) ||
          /^blob:[0-9a-f]{64}$/.test(g.scope),
        "unsupported scope",
      );
    assert.deepEqual(g, grant(g.role, g.scope), "model or resource mismatch");
    const receipt = await this.decision("grant/" + slot, { slot, ...g });
    return this.#start(slot, g.role, g.scope, g.gb, receipt);
  }
  async decision(key: string, proposal: object) {
    const approval = await this.reviewDecision(key, proposal);
    assert(approval, "missing Astra decision");
    return approval;
  }
  async reviewDecision(key: string, proposal: object) {
    this.open();
    await this.runner.status(this.worker("astra"));
    const payload = {
      task: this.task,
      base: this.current().base,
      key,
      proposal,
    };
    const response = await this.ask("astra", "decision/" + key, {
      action: "decide",
      payload,
    });
    const answer = JSON.parse(response.text);
    if (JSON.stringify(answer) === "{}") return null;
    assert.deepEqual(answer, { approve: payload }, "missing Astra decision");
    return response.id;
  }
  async #start(
    slot: string,
    role: Role,
    scope: string,
    gb: number,
    receipt: string | null,
    existing?: string,
  ) {
    const db = this.store;
    const { w, fresh, state } = db.tx(() => {
      this.open();
      const old = db.one(
        "SELECT * FROM workers WHERE task=? AND slot=?",
        this.task,
        slot,
      );
      if (old)
        assert(
          old.receipt === receipt && old.role === role && old.scope === scope,
          "grant replay",
        );
      const id = old ? String(old.id) : (existing ?? uid("ses"));
      if (existing) assert.equal(id, existing, "wrong authority session");
      if (!old && role === "developer") {
        const slots = db.all(
          "SELECT id FROM workers WHERE task=? AND role='developer'",
          this.task,
        );
        assert(slots.length < 3, "session limit");
      }
      if (!old)
        db.run(
          "INSERT INTO workers VALUES(?,?,?,?,?,?,?,?,?,?)",
          this.task,
          slot,
          id,
          role,
          JSON.stringify(model(role, this.effort)),
          scope,
          gb,
          uid("grant"),
          receipt,
          "starting",
        );
      return {
        w: { id, role, scope, effort: this.effort },
        fresh: !old,
        state: old?.state,
      };
    });
    if (fresh && !existing) await this.runner.start(w);
    else if (state !== "ready") await this.runner.status(w); // Unknown launch is never retried.
    db.tx(() => {
      this.open();
      db.run("UPDATE workers SET state='ready' WHERE id=?", w.id);
    });
    return w;
  }
  async ask(slot: string, key: string, packet: object) {
    const db = this.store,
      w = this.worker(slot),
      text = "P2:" + JSON.stringify(packet);
    const { message, fresh, cached } = db.tx(() => {
      this.open();
      const old = db.one(
        "SELECT * FROM turns WHERE task=? AND key=?",
        this.task,
        key,
      );
      if (old)
        assert(old.worker === w.id && old.prompt === text, "event collision");
      const message = old ? String(old.message) : uid("msg");
      if (!old)
        db.run(
          "INSERT INTO turns VALUES(?,?,?,?,?,NULL,NULL,'uncertain')",
          this.task,
          key,
          w.id,
          message,
          text,
        );
      return {
        message,
        fresh: !old,
        cached:
          old?.state === "done"
            ? { id: String(old.reply), text: String(old.result) }
            : null,
      };
    });
    if (cached) return cached;
    if (fresh) await this.runner.followUp(w, message, text);
    const result = await this.runner.result(w, message);
    assert(
      this.runner.pods
        ? Buffer.byteLength(result.text) <= 160 * 1024
        : result.text.length <= 8192,
    );
    db.tx(() => {
      this.open();
      const change = db.run(
        "UPDATE turns SET state='done',reply=?,result=? WHERE message=? AND state='uncertain'",
        result.id,
        result.text,
        message,
      );
      if (!change.changes)
        assert(
          db.one(
            "SELECT 1 FROM turns WHERE message=? AND reply=? AND result=?",
            message,
            result.id,
            result.text,
          ),
        );
    });
    return result;
  }
  relay(key: string, from: string, to: string, body: string) {
    this.store.tx(() => {
      this.open();
      const sender = this.worker(from),
        recipient = this.worker(to);
      assert(
        to !== "astra" &&
          sender.id !== recipient.id &&
          body.length > 0 &&
          Buffer.byteLength(body) <= 512,
        "relay scope",
      );
      this.store.run(
        "INSERT INTO mail VALUES(?,?,?,?,?)",
        this.task,
        key,
        sender.id,
        recipient.id,
        body,
      );
    });
  }
  inbox(slot: string) {
    return this.store.all(
      "SELECT key,sender,body FROM mail WHERE task=? AND recipient=? ORDER BY rowid",
      this.task,
      this.worker(slot).id,
    );
  }
  original(slot: string, key: string) {
    const row = this.store.one(
      "SELECT result FROM turns WHERE task=? AND key=? AND worker=? AND state='done'",
      this.task,
      key,
      this.worker(slot).id,
    );
    assert(row, "scope mismatch");
    return String(row.result);
  }
  async cancel() {
    const db = this.store;
    db.tx(() => {
      this.open();
      db.run("UPDATE tasks SET state='cancelling' WHERE task=?", this.task);
    });
    const rows = db.all("SELECT * FROM workers WHERE task=?", this.task);
    await Promise.all(
      rows.map((r) =>
        this.runner.cancel({
          id: String(r.id),
          role: r.role as Role,
          effort: this.effort,
        }),
      ),
    );
    db.run("UPDATE tasks SET state='cancel requested' WHERE task=?", this.task);
  }
}
