import assert from "node:assert/strict";
import { Control } from "./control.js";
import type { Fleet } from "./fleet.js";
import { Spend } from "./spend.js";
import {
  catalog,
  attemptLimit,
  scope,
  type Request,
  validateProfile,
} from "./profiles.js";
export { scope, type Request } from "./profiles.js";
import type { Runner } from "./runner.js";
import { canaryObjective, type Profile, type Case } from "./candidate.js";
import { develop } from "./engineering.js";
import { resources, usage } from "./evidence.js";

type Assignment = {
  profile: Profile;
  scenario?: Case;
  runner: (r: Request) => Runner;
};
export class Desk {
  readonly spend: Spend;
  private get approved(): Assignment[] {
    if (!this.projectRunner) return this.fixed;
    const runner = this.projectRunner;
    return [
      ...this.fixed,
      ...this.fleet.db
        .all("SELECT profile FROM project_profiles ORDER BY repo,base")
        .map((row) => ({
          profile: validateProfile(JSON.parse(String(row.profile))),
          runner,
        })),
    ];
  }
  constructor(
    readonly fleet: Fleet,
    private fixed: Assignment[] = [],
    private projectRunner?: Assignment["runner"],
  ) {
    this.spend = new Spend(fleet.db);
    catalog(fleet.db);
    fleet.db.db.exec(
      `CREATE TABLE IF NOT EXISTS development(id TEXT PRIMARY KEY,scope TEXT UNIQUE,request TEXT,state TEXT,created INTEGER,result TEXT);
       CREATE TABLE IF NOT EXISTS development_end(id TEXT PRIMARY KEY REFERENCES development(id),finished INTEGER NOT NULL);`,
    );
    // Never replay a possibly sent prompt after controller interruption.
    for (const r of fleet.db.all(
      "SELECT id FROM development WHERE state='running'",
    ))
      this.close(String(r.id), "interrupted");
  }
  private permission(key: string, effort: string, now: number) {
    return this.fleet.db.one(
      `SELECT id, json_extract(policy,'$.end') AS expires, json_extract(policy,'$.calls') AS calls, json_extract(policy,'$.fen') AS fen
       FROM allowances WHERE cancelled=0 AND json_extract(policy,'$.scope')=? AND json_extract(policy,'$.kind')='managed'
       AND json_extract(policy,'$.start')<=? AND json_extract(policy,'$.end')>? AND json_extract(policy,'$.effort')=?
       AND NOT EXISTS (SELECT 1 FROM development WHERE scope=? OR id=allowances.id)
       AND NOT EXISTS (SELECT 1 FROM tasks WHERE task=allowances.id)`,
      key,
      now,
      now,
      effort,
      key,
    );
  }
  status() {
    const db = this.fleet.db;
    const budget = this.spend.status();
    const now = Date.now();
    const drafts = this.projectRunner
      ? db
          .all(
            `SELECT scope,request FROM project_drafts d WHERE NOT EXISTS (SELECT 1 FROM development j WHERE j.scope=d.scope) ORDER BY created DESC`,
          )
          .map((row) => {
            const request: Request = JSON.parse(String(row.request));
            const grant = this.permission(
              String(row.scope),
              request.effort,
              now,
            );
            return {
              scope: row.scope,
              request,
              approval: grant
                ? {
                    effort: request.effort,
                    expires: grant.expires,
                    calls: grant.calls,
                    fen: grant.fen,
                  }
                : null,
            };
          })
      : [];
    const profiles = this.approved.map(({ profile: p }) => ({
      windows:
        p.mode === "inspect"
          ? ["low", "medium", "high"].flatMap((effort) => {
              const key = scope(
                {
                  repo: p.repo,
                  base: p.base,
                  effort,
                  id: "",
                  objective: canaryObjective,
                  criteria: "",
                },
                p,
              );
              const grant = this.permission(key, effort, now);
              return grant
                ? [
                    {
                      effort,
                      expires: grant.expires,
                      calls: grant.calls,
                      fen: grant.fen,
                    },
                  ]
                : [];
            })
          : this.projectRunner
            ? drafts
                .filter(
                  (d) =>
                    d.request.repo === p.repo &&
                    d.request.base === p.base &&
                    d.approval,
                )
                .map((d) => ({
                  ...d.approval!,
                  objective: d.request.objective,
                  criteria: d.request.criteria,
                }))
            : undefined,
      mode: p.mode ?? "development",
      objective: p.mode === "inspect" ? canaryObjective : undefined,
      repo: p.repo,
      base: p.base,
      paths: Object.keys(p.files),
      test: p.test,
    }));
    const poolReady = this.fleet.ready && this.fleet.enabled;
    return {
      budget,
      drafts,
      poolReady,
      now,
      enabled:
        poolReady &&
        !budget.reason &&
        profiles.some((p) => p.windows === undefined || p.windows.length > 0),
      profiles,
      jobs: db
        .all(
          "SELECT d.*,e.finished FROM development d LEFT JOIN development_end e ON d.id=e.id ORDER BY created DESC LIMIT 30",
        )
        .map((j) => {
          const id = String(j.id);
          return {
            id,
            state: j.state,
            request: JSON.parse(String(j.request)),
            result: j.result ? JSON.parse(String(j.result)) : undefined,
            money: this.spend.totals(id),
            usage: usage(db, id),
            elapsedMs:
              j.finished === null
                ? null
                : Number(j.finished) - Number(j.created),
            peakGB: resources(db, id),
            workers: db.all(
              "SELECT w.role,w.id,l.uid,l.name,l.phase,l.gb,l.admitted-l.created AS queueMs,(SELECT count(*) FROM leases q WHERE q.phase='queued' AND q.rowid<=l.rowid) AS position FROM workers w LEFT JOIN leases l ON w.id=l.session WHERE w.task=? ORDER BY w.rowid",
              id,
            ),
            attempts: db.all(
              "SELECT number,state FROM attempts WHERE task=? ORDER BY number",
              id,
            ),
            checks: db.all(
              "SELECT digest,attempt,json_extract(outcome,'$.passed') AS passed,json_extract(outcome,'$.failure') AS failure FROM runs WHERE task=? ORDER BY rowid",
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
  private match(r: Request) {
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
    const a = this.approved.find(
      (x) => x.profile.repo === r.repo && x.profile.base === r.base,
    );
    assert(a);
    if (a.profile.mode === "inspect")
      assert(r.objective === canaryObjective && r.criteria === "");
    return { key: scope(r, a.profile), a };
  }
  save(r: Request) {
    const { key, a } = this.match(r);
    assert(this.projectRunner && !a.profile.mode);
    const db = this.fleet.db;
    if (!db.one("SELECT 1 FROM project_drafts WHERE scope=?", key)) {
      assert(
        Number(
          db.one(
            "SELECT count(*) AS n FROM project_drafts d WHERE NOT EXISTS (SELECT 1 FROM development j WHERE j.scope=d.scope)",
          )!.n,
        ) < 32,
      );
      db.run(
        "INSERT INTO project_drafts VALUES(?,?,?)",
        key,
        JSON.stringify(r),
        Date.now(),
      );
    }
    return key;
  }
  discard(key: string) {
    const db = this.fleet.db;
    db.run(
      `DELETE FROM project_drafts WHERE scope=? AND NOT EXISTS (SELECT 1 FROM development WHERE scope=project_drafts.scope) AND NOT EXISTS (SELECT 1 FROM allowances WHERE cancelled=0 AND json_extract(policy,'$.scope')=? AND json_extract(policy,'$.end')>?)`,
      key,
      key,
      Date.now(),
    );
  }
  submit(r: Request) {
    const { key } = this.match(r),
      db = this.fleet.db;
    const prior = db.one(
      "SELECT id,scope FROM development WHERE id=? OR scope=?",
      r.id,
      key,
    );
    if (prior) {
      assert(prior.scope === key);
      return String(prior.id);
    }
    assert(
      this.fleet.ready && this.fleet.enabled && !this.spend.status().reason,
    );
    const now = Date.now();
    const permission = this.permission(key, r.effort, now);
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
  private finish(id: string, state: string, result: string | null) {
    const db = this.fleet.db;
    return db.tx(() => {
      if (
        !db.run(
          "UPDATE development SET state=?,result=? WHERE id=? AND state IN ('queued','running')",
          state,
          result,
          id,
        ).changes
      )
        return false;
      db.run("INSERT INTO development_end VALUES(?,?)", id, Date.now());
      return true;
    });
  }
  close(id: string, state = "cancelled") {
    if (!this.finish(id, state, null)) return;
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
    const limit =
      this.projectRunner && !a.profile.mode
        ? attemptLimit(
            Number(
              db.one(
                "SELECT json_extract(policy,'$.calls') AS cap FROM allowances WHERE id=?",
                r.id,
              )?.cap,
            ),
          )
        : 9;
    const result = await develop(c, runner, a.profile, a.scenario, limit);
    if (!this.finish(r.id, String(c.current().state), JSON.stringify(result)))
      return;
    this.spend.cancel(r.id);
    if (a.profile.mode === "inspect" || this.projectRunner)
      this.spend.stop("paused");
  }
}
