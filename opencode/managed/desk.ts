import assert from "node:assert/strict";
import { Control } from "./control.js";
import type { Fleet } from "./fleet.js";
import { Spend } from "./spend.js";
import { hash } from "./project.js";
import type { Runner } from "./runner.js";
import { canaryObjective, type Profile, type Case } from "./candidate.js";
import { develop } from "./engineering.js";

export type Request = {
  id: string;
  repo: string;
  base: string;
  effort: string;
  objective: string;
  criteria: string;
};
export function scope(r: Request, p: Profile) {
  return hash(
    JSON.stringify([
      r.repo,
      r.base,
      r.effort,
      r.objective,
      r.criteria,
      p.files,
      p.mode ?? "development",
      p.test,
      hash(p.check),
    ]),
  );
}
type Assignment = {
  profile: Profile;
  scenario?: Case;
  runner: (r: Request) => Runner;
};
export class Desk {
  readonly spend: Spend;
  constructor(
    readonly fleet: Fleet,
    private approved: Assignment[] = [],
  ) {
    this.spend = new Spend(fleet.db);
    fleet.db.db.exec(
      "CREATE TABLE IF NOT EXISTS development(id TEXT PRIMARY KEY,scope TEXT UNIQUE,request TEXT,state TEXT,created INTEGER,result TEXT)",
    );
    // Never replay a possibly sent prompt after controller interruption.
    for (const r of fleet.db.all(
      "SELECT id FROM development WHERE state='running'",
    ))
      this.close(String(r.id), "interrupted");
  }
  status() {
    const db = this.fleet.db;
    const budget = this.spend.status();
    return {
      budget,
      enabled:
        this.approved.length > 0 &&
        this.fleet.ready &&
        this.fleet.enabled &&
        !budget.reason &&
        (!this.approved.some((x) => x.profile.mode === "inspect") ||
          !!db.one(
            "SELECT 1 FROM allowances WHERE cancelled=0 AND json_extract(policy,'$.kind')='managed' AND json_extract(policy,'$.start')<=? AND json_extract(policy,'$.end')>?",
            Date.now(),
            Date.now(),
          )),
      profiles: this.approved.map(({ profile: p }) => ({
        mode: p.mode ?? "development",
        objective: p.mode === "inspect" ? canaryObjective : undefined,
        repo: p.repo,
        base: p.base,
        paths: Object.keys(p.files),
        test: p.test,
      })),
      jobs: db
        .all("SELECT * FROM development ORDER BY created DESC LIMIT 30")
        .map((j) => {
          const id = String(j.id);
          return {
            id,
            state: j.state,
            request: JSON.parse(String(j.request)),
            result: j.result ? JSON.parse(String(j.result)) : undefined,
            money: this.spend.totals(id),
            workers: db.all(
              "SELECT w.role,w.id,l.uid,l.name,l.phase,l.gb,(SELECT count(*) FROM leases q WHERE q.phase='queued' AND q.rowid<=l.rowid) AS position FROM workers w LEFT JOIN leases l ON w.id=l.session WHERE w.task=? ORDER BY w.rowid",
              id,
            ),
            attempts: db.all(
              "SELECT number,state FROM attempts WHERE task=? ORDER BY number",
              id,
            ),
            checks: db.all(
              "SELECT digest,attempt,json_extract(outcome,'$.passed') AS passed FROM runs WHERE task=? ORDER BY rowid",
              id,
            ),
            reviews: db.all(
              "SELECT digest,role,json_extract(result,'$.outcome') AS outcome FROM verdicts WHERE task=? ORDER BY rowid",
              id,
            ),
          };
        }),
    };
  }
  submit(r: Request) {
    assert.deepEqual(Object.keys(r).sort(), [
      "base",
      "criteria",
      "effort",
      "id",
      "objective",
      "repo",
    ]);
    assert(
      Object.values(r).every((v) => typeof v === "string") &&
        /^[a-f0-9-]{36}$/.test(r.id) &&
        r.objective.trim() &&
        r.objective.length <= 1500 &&
        r.criteria.length <= 1000 &&
        ["low", "medium", "high"].includes(r.effort),
    );
    const db = this.fleet.db;
    const a = this.approved.find(
      (x) => x.profile.repo === r.repo && x.profile.base === r.base,
    );
    assert(a);
    if (a.profile.mode === "inspect")
      assert(r.objective === canaryObjective && r.criteria === "");
    const key = scope(r, a.profile);
    const prior = db.one(
      "SELECT id,scope FROM development WHERE id=? OR scope=?",
      r.id,
      key,
    );
    if (prior) {
      assert(prior.scope === key);
      return String(prior.id);
    }
    assert(this.status().enabled);
    const now = Date.now();
    const permission = db.one(
      "SELECT id FROM allowances WHERE cancelled=0 AND json_extract(policy,'$.scope')=? AND json_extract(policy,'$.kind')='managed' AND json_extract(policy,'$.start')<=? AND json_extract(policy,'$.end')>? AND json_extract(policy,'$.effort')=?",
      key,
      now,
      now,
      r.effort,
    );
    assert(permission, "not approved");
    const id = String(permission.id);
    assert(!db.one("SELECT 1 FROM tasks WHERE task=?", id));
    db.run(
      "INSERT INTO development VALUES(?,?,?,'queued',?,NULL)",
      id,
      key,
      JSON.stringify({ ...r, id }),
      now,
    );
    return id;
  }
  close(id: string, state = "cancelled") {
    const db = this.fleet.db;
    if (
      !db.run(
        "UPDATE development SET state=? WHERE id=? AND state IN ('queued','running')",
        state,
        id,
      ).changes
    )
      return;
    this.spend.cancel(id);
    if (this.approved.some((x) => x.profile.mode === "inspect"))
      this.spend.stop("paused");
    this.fleet.stop(id, state);
  }
  tick() {
    const db = this.fleet.db;
    for (const row of db.all(
      "SELECT d.id,d.state,a.policy FROM development d JOIN allowances a ON a.id=d.id WHERE d.state IN ('running','queued')",
    )) {
      const id = String(row.id);
      if (Date.now() >= JSON.parse(String(row.policy)).end)
        this.close(id, "expired");
      else if (
        !this.spend.active(id) ||
        !this.fleet.ready ||
        !this.fleet.enabled
      )
        this.close(id, "stopped");
    }
    if (
      !this.approved.length ||
      !this.fleet.ready ||
      !this.fleet.enabled ||
      this.spend.status().reason
    )
      return;
    const j = db.one(
      "SELECT * FROM development WHERE state='queued' ORDER BY created LIMIT 1",
    );
    if (!j) return;
    const r: Request = JSON.parse(String(j.request));
    const a = this.approved.find(
      (x) => x.profile.repo === r.repo && scope(r, x.profile) === j.scope,
    );
    if (!a) return this.close(r.id, "profile changed");
    if (
      !db.run(
        "UPDATE development SET state='running' WHERE id=? AND state='queued'",
        r.id,
      ).changes
    )
      return;
    this.run(r, a).catch(() => this.close(r.id, "blocked"));
  }
  private async run(r: Request, a: Assignment) {
    const target = a.runner(r),
      db = this.fleet.db;
    // Bound controller-initiated prompts including principals separately
    // from the last-hop liability gate. Workspace operations use no model.
    const runner: Runner = {
      pods: target.pods,
      start: (w) => target.start(w),
      status: (w) => target.status(w),
      cancel: (w) => target.cancel(w),
      cleanup: (w) => target.cleanup(w),
      finish: async (w) => target.finish?.(w),
      result: (w, id) => target.result(w, id),
      followUp: async (w, id, text) => {
        assert(
          this.fleet.ready && this.fleet.enabled && this.spend.active(r.id),
          "authority expired",
        );
        const row = db.one(
          `SELECT d.scope,json_extract(a.policy,'$.calls') AS cap FROM development d JOIN allowances a ON a.id=d.id WHERE d.id=? AND d.state='running' AND a.cancelled=0`,
          r.id,
        );
        assert(row && row.scope === scope(r, a.profile));
        const count = db.one(
          "SELECT count(*) AS n FROM turns WHERE task=? AND json_extract(substr(prompt,4),'$.action')!='workspace'",
          r.id,
        )!;
        assert(Number(count.n) <= Number(row.cap), "controller call limit");
        return target.followUp(w, id, text);
      },
    };
    const c = new Control(
      db,
      runner,
      r.id,
      r.base,
      JSON.stringify({ objective: r.objective, criteria: r.criteria }),
      r.effort,
    );
    const result = await develop(c, runner, a.profile, a.scenario);
    db.run(
      "UPDATE development SET state=?,result=? WHERE id=? AND state='running'",
      c.current().state,
      JSON.stringify(result),
      r.id,
    );
    this.spend.cancel(r.id);
    if (a.profile.mode === "inspect") this.spend.stop("paused");
  }
}
