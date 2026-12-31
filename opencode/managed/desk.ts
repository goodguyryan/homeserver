import assert from "node:assert/strict";
import { Control } from "./control.js";
import type { Fleet } from "./fleet.js";
import { Spend } from "./spend.js";
import {
  catalog,
  attemptLimit,
  projectAttempts,
  projectCalls,
  flashCalls,
  scope,
  type Request,
  validateProfile,
} from "./profiles.js";
export { scope, type Request } from "./profiles.js";
import type { Runner } from "./runner.js";
import {
  canary,
  canaryObjective,
  type Profile,
  type Case,
} from "./candidate.js";
import { develop } from "./engineering.js";
import { resources, usage } from "./evidence.js";
import { schema as nativeSchema } from "./investigation.js";

type Assignment = {
  profile: Profile;
  scenario?: Case;
  runner: (r: Request) => Runner;
};
export class Desk {
  readonly spend: Spend;
  private running = new Set<string>();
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
    nativeSchema(fleet.db);
    fleet.db.db.exec(
      `CREATE TABLE IF NOT EXISTS plan_recovery(task TEXT PRIMARY KEY,message TEXT UNIQUE NOT NULL,requested INTEGER NOT NULL,previousPolicy TEXT NOT NULL,previousError TEXT,previousEnd INTEGER NOT NULL);
       CREATE TABLE IF NOT EXISTS review_recovery(task TEXT PRIMARY KEY,message TEXT UNIQUE NOT NULL,requested INTEGER NOT NULL,previousPolicy TEXT NOT NULL,previousError TEXT,previousEnd INTEGER NOT NULL);
       CREATE TABLE IF NOT EXISTS correction_recovery(task TEXT PRIMARY KEY,message TEXT UNIQUE NOT NULL,requested INTEGER NOT NULL,previousPolicy TEXT NOT NULL,previousError TEXT,previousEnd INTEGER NOT NULL);
       CREATE TABLE IF NOT EXISTS development_errors(id TEXT PRIMARY KEY,error TEXT NOT NULL);
       CREATE TABLE IF NOT EXISTS development(id TEXT PRIMARY KEY,scope TEXT UNIQUE,request TEXT,state TEXT,created INTEGER,result TEXT);
       CREATE TABLE IF NOT EXISTS development_end(id TEXT PRIMARY KEY REFERENCES development(id),finished INTEGER NOT NULL);`,
    );
    // Never replay a possibly sent prompt after controller interruption.
    for (const r of fleet.db.all(
      "SELECT id FROM development WHERE state IN ('queued','running')",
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
            return { scope: row.scope, request };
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
          : undefined,
      mode: p.mode ?? "development",
      objective: p.mode === "inspect" ? canaryObjective : undefined,
      repo: p.repo,
      base: p.base,
      paths: Object.keys(p.files),
      test: p.test,
    }));
    const poolReady = this.fleet.ready && this.fleet.enabled;
    const mode = db.one("SELECT state FROM inference_policy")!.state;
    const projectReady =
      !db.one(
        "SELECT 1 FROM change_ticket JOIN tasks USING(task) WHERE state='open'",
      ) &&
      !db.one(
        "SELECT 1 FROM native_runs JOIN tasks USING(task) WHERE state='open'",
      ) &&
      !!this.projectRunner &&
      this.fleet.ready &&
      !this.fleet.fault &&
      (mode === "paused" || mode === "owner") &&
      !db.one("SELECT 1 FROM development WHERE state IN ('queued','running')");
    return {
      live: {
        available: projectReady,
        paused: mode === "suspended",
        disabled: mode === "disabled",
        attempts: projectAttempts,
        calls: projectCalls(projectAttempts),
        flashCalls: flashCalls(projectAttempts),
      },
      budget,
      drafts,
      poolReady,
      now,
      enabled:
        poolReady && !budget.reason && profiles.some((p) => p.windows?.length),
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
            recoverable:
              projectReady && j.state === "blocked" && !!this.blockedPlan(id),
            continuation:
              projectReady && j.state === "blocked"
                ? this.blockedReview(id)?.stage
                : undefined,
            error: db.one("SELECT error FROM development_errors WHERE id=?", id)
              ?.error,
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
  private beginOwnerRun() {
    const db = this.fleet.db;
    assert(
      !db.one(
        "SELECT 1 FROM change_ticket JOIN tasks USING(task) WHERE state='open'",
      ),
    );
    assert(
      !db.one(
        "SELECT 1 FROM native_runs JOIN tasks USING(task) WHERE state='open'",
      ),
    );
    assert(this.fleet.ready && !this.fleet.fault);
    assert(
      !db.one("SELECT 1 FROM development WHERE state IN ('queued','running')"),
    );

    const now = Date.now();
    assert(
      db.run(
        "UPDATE inference_policy SET state='owner',zone='Asia/Singapore',funding=NULL WHERE state IN ('paused','owner')",
      ).changes,
    );
    db.run("UPDATE switch SET enabled=1");
    return now;
  }
  private blockedPlan(id: string) {
    const db = this.fleet.db;
    if (!db.one("SELECT 1 FROM sqlite_master WHERE name='native_sends'"))
      return;
    return db.one(
      `SELECT d.request,d.scope,a.policy,x.message,e.error,f.finished
      FROM development d JOIN development_end f ON f.id=d.id
      JOIN allowances a ON a.id=d.id JOIN tasks t ON t.task=d.id
      JOIN turns x ON x.task=d.id JOIN workers w ON w.id=x.worker AND w.task=d.id
      JOIN native_sends n ON n.message=x.message AND n.task=d.id
      JOIN provider_approval p ON p.task=d.id AND p.account=n.account
      JOIN provider_queue q ON q.id=x.message AND q.task=d.id AND q.session=w.id
      LEFT JOIN development_errors e ON e.id=d.id
      WHERE d.id=? AND d.state='blocked' AND t.state='blocked' AND t.digest IS NULL
      AND a.cancelled=1 AND json_extract(a.policy,'$.approval')='owner/run/'||d.id
      AND x.key='plan' AND x.state='uncertain' AND x.reply IS NULL
      AND w.role='astra' AND w.slot='astra' AND w.state='ready'
      AND q.state='blocked' AND q.op='turn'
      AND NOT EXISTS (SELECT 1 FROM turns WHERE task=d.id AND key!='plan')
      AND NOT EXISTS (SELECT 1 FROM liability WHERE run=d.id)
      AND NOT EXISTS (SELECT 1 FROM native_usage WHERE message=x.message)
      AND NOT EXISTS (SELECT 1 FROM plan_recovery WHERE task=d.id)`,
      id,
    );
  }
  // Old versions could block before review on a correctly bound scalar
  // hash, or ask for a yes/no approval of an unresolved disagreement.
  // Never reopen an ambiguous send, a rejected grant or a failed test.
  private blockedReview(id: string) {
    const db = this.fleet.db;
    if (
      !this.projectRunner ||
      !db.one("SELECT 1 FROM sqlite_master WHERE name='native_usage'")
    )
      return;
    const row = db.one(
      `SELECT d.request,d.scope,a.policy,x.message,x.key,x.result,x.prompt,e.error,f.finished,
      t.digest,r.attempt,r.outcome,b.result AS brief
      FROM development d JOIN development_end f ON f.id=d.id
      JOIN allowances a ON a.id=d.id JOIN tasks t ON t.task=d.id
      JOIN provider_approval p ON p.task=d.id
      JOIN turns x ON x.task=d.id AND x.rowid=(SELECT max(rowid) FROM turns WHERE task=d.id)
      JOIN workers w ON w.id=x.worker AND w.task=d.id
      JOIN provider_queue q ON q.id=x.message AND q.task=d.id AND q.session=x.worker
      JOIN turns b ON b.task=d.id AND b.key='findings' AND b.state='done'
      LEFT JOIN development_errors e ON e.id=d.id
      LEFT JOIN attempts h ON h.task=d.id AND h.number=1 AND h.state='active'
      LEFT JOIN runs r ON r.task=d.id AND r.attempt=h.id AND r.digest=t.digest
      WHERE d.id=? AND t.state='blocked' AND d.state='blocked' AND a.cancelled=1
      AND json_extract(a.policy,'$.approval')='owner/run/'||d.id
      AND x.state='done' AND q.state='done' AND q.reply=x.reply AND q.result=x.result
      AND NOT EXISTS (SELECT 1 FROM correction_recovery WHERE task=d.id)
      AND (x.key='decision/accept/'||r.attempt OR NOT EXISTS (SELECT 1 FROM review_recovery WHERE task=d.id))
      AND NOT EXISTS (SELECT 1 FROM leases WHERE task=d.id AND released IS NULL)
      AND NOT EXISTS (SELECT 1 FROM turns WHERE task=d.id AND state!='done')
      AND NOT EXISTS (SELECT 1 FROM attempts WHERE task=d.id AND number>1)
      AND ((x.key='decision/accept/'||r.attempt AND w.slot='astra' AND w.role='astra'
         AND EXISTS(SELECT 1 FROM native_usage WHERE message=x.message)
         AND (SELECT count(DISTINCT worker) FROM verdicts WHERE task=d.id AND digest=t.digest AND attempt=r.attempt
          AND role IN ('tester','reviewer') AND json_extract(result,'$.outcome')='pass')=2
         AND EXISTS(SELECT 1 FROM turns WHERE task=d.id AND key='verify/1' AND state='done'
          AND json_extract(result,'$.passed')=1 AND json_extract(result,'$.identity.task')=d.id
          AND json_extract(result,'$.identity.attempt')=r.attempt AND json_extract(result,'$.identity.revision')=t.digest
          AND json_extract(result,'$.logHash')=json_extract(substr(x.prompt,4),'$.payload.proposal.verified')))
        OR (x.key='decision/resolve' AND w.slot='astra' AND t.digest IS NULL
         AND NOT EXISTS(SELECT 1 FROM attempts WHERE task=d.id)
         AND EXISTS(SELECT 1 FROM native_usage WHERE message=x.message))
        OR (x.key IN ('tester/report/1','reviewer/report/1') AND w.slot=w.role||'-1'
         AND x.key=w.role||'/report/1' AND r.outcome IS NOT NULL
         AND EXISTS(SELECT 1 FROM liability WHERE run=d.id AND id=x.message AND json_extract(usage,'$.providerID')=x.reply)))`,
      id,
    );
    if (!row) return;
    try {
      const v = JSON.parse(String(row.result));
      if (row.key === "decision/resolve") {
        const brief = JSON.parse(String(row.brief));
        if (
          brief.disagreement &&
          brief.disagreement !== "none" &&
          JSON.stringify(v) === "{}"
        )
          return Object.assign(row, { stage: "resolution" });
        return;
      }
      const check = JSON.parse(String(row.outcome)),
        prompt = JSON.parse(String(row.prompt).slice(3));
      if (row.key === "decision/accept/" + row.attempt) {
        const identity = {
          task: id,
          attempt: row.attempt,
          revision: row.digest,
        };
        assert.deepEqual(v, {});
        assert.equal(check.passed, true);
        assert.deepEqual(check.identity, identity);
        assert.deepEqual(prompt.payload.proposal.identity, identity);
        return Object.assign(row, { stage: "correction" });
      }
      if (
        check.passed === true &&
        v.outcome === "pass" &&
        v.task === id &&
        v.attempt === row.attempt &&
        v.revision === row.digest &&
        typeof v.evidence === "string" &&
        /^[a-f0-9]{64}$/.test(v.evidence) &&
        Array.isArray(prompt.evidence) &&
        prompt.evidence.length === 1 &&
        prompt.evidence[0] === v.evidence
      )
        return Object.assign(row, { stage: "report" });
    } catch {
      return;
    }
  }
  // Explicit, one-time owner recovery only. Keep the original send and grant
  // history. No new planning turn, worker slot, attempt or call budget.
  recover(id: string, kind: "plan" | "review") {
    const db = this.fleet.db;
    return db.tx(() => {
      const old =
        kind === "plan" ? this.blockedPlan(id) : this.blockedReview(id);
      assert(old && this.projectRunner);
      const r: Request = JSON.parse(String(old.request)),
        { a, key } = this.match(r);
      assert(!a.profile.mode && r.id === id && key === old.scope);
      const now = this.beginOwnerRun();
      db.run(
        kind === "plan"
          ? "INSERT INTO plan_recovery VALUES(?,?,?,?,?,?)"
          : "stage" in old && old.stage === "correction"
            ? "INSERT INTO correction_recovery VALUES(?,?,?,?,?,?)"
            : "INSERT INTO review_recovery VALUES(?,?,?,?,?,?)",
        id,
        old.message,
        now,
        old.policy,
        old.error,
        old.finished,
      );
      db.run(
        "UPDATE allowances SET cancelled=0,policy=json_set(policy,'$.start',?,'$.end',?) WHERE id=?",
        now,
        now + 30 * 60000,
        id,
      );
      db.run("DELETE FROM development_errors WHERE id=?", id);
      db.run("DELETE FROM development_end WHERE id=?", id);
      db.run("UPDATE tasks SET state='open' WHERE task=?", id);
      db.run("UPDATE development SET state='queued' WHERE id=?", id);
      return id;
    });
  }
  // Only an authenticated Run live POST reaches this transaction. A saved draft
  // has no authority. Retransmission by client ID or exact scope is read-only.
  runLive(r: Request) {
    const { key, a } = this.match(r),
      db = this.fleet.db;
    assert(this.projectRunner && !a.profile.mode);
    return db.tx(() => {
      const prior = db.one(
        "SELECT id,scope FROM development WHERE id=? OR scope=? ORDER BY id=? DESC LIMIT 1",
        r.id,
        key,
        r.id,
      );
      if (prior) {
        assert(prior.scope === key);
        return String(prior.id);
      }
      assert(!db.one("SELECT 1 FROM tasks WHERE task=?", r.id));
      assert(!db.one("SELECT 1 FROM jobs WHERE id=?", r.id));
      const now = this.beginOwnerRun();
      db.run(
        "INSERT OR IGNORE INTO project_drafts VALUES(?,?,?)",
        key,
        JSON.stringify(r),
        now,
      );
      this.spend.approve({
        id: r.id,
        kind: "managed",
        scope: key,
        effort: r.effort as "low" | "medium" | "high",
        start: now,
        end: now + 30 * 60000,
        calls: projectCalls(projectAttempts),
        flashCalls: flashCalls(projectAttempts),
        fen: null,
        approval: "owner/run/" + r.id,
      });
      db.run(
        "INSERT INTO development VALUES(?,?,?,'queued',?,NULL)",
        r.id,
        key,
        JSON.stringify(r),
        now,
      );
      return r.id;
    });
  }
  submit(r: Request) {
    const { key, a } = this.match(r),
      db = this.fleet.db;
    assert(!this.projectRunner || a.profile.mode === "inspect");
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
    if (
      this.fleet.db.one(
        "SELECT 1 FROM development WHERE id=? AND json_extract(request,'$.base')=?",
        id,
        canary().base,
      )
    )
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
      // Sender cancels the allowance before the waiting relay reads the
      // failure. Let that runner close as blocked before offering recovery.
      // After a restart there is no local waiter, so stop as usual.
      else if (
        this.running.has(id) &&
        db.one("SELECT 1 FROM development_errors WHERE id=?", id)
      )
        continue;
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
    this.running.add(r.id);
    this.run(r, a)
      .catch(() => {
        const last = db.one(
          "SELECT key,result FROM turns WHERE task=? ORDER BY rowid DESC LIMIT 1",
          r.id,
        );
        if (last && /^[a-z0-9_/-]{1,100}$/.test(String(last.key)))
          db.run(
            "INSERT OR IGNORE INTO development_errors VALUES(?,?)",
            r.id,
            last.key === "resolution"
              ? "Astra did not provide a verified resolution. Check the disagreement before proceeding."
              : String(last.key).startsWith("correction/")
                ? "Astra did not authorize a correction. The candidate remains declined."
                : String(last.key).startsWith("decision/") &&
                    String(last.result).replace(/\s/g, "") === "{}"
                  ? "Astra declined " +
                    String(last.key).slice(9) +
                    ". Review the goal and project scope."
                  : "Stopped at " +
                    last.key +
                    ". Check the provider evidence and worker status.",
          );
        this.close(r.id, "blocked");
      })
      .finally(() => this.running.delete(r.id));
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
    if (a.profile.mode === "inspect") this.spend.stop("paused");
  }
}
