import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { Ledger, routeFor } from "./budget.js";
import { grant } from "./control.js";
import { type Runner, type Worker } from "./runner.js";
import { model } from "./server.js";
import { scripted } from "./operation.js";
import { hash } from "./project.js";
import { next, type Lease } from "./pool.js";
import { type Cluster, type Pod, validatePod } from "./kube.js";
import {
  inputDigest,
  projectGeneration,
  type Assignment,
  type Receipt,
  verifyReceipt,
  limit,
} from "./contract.js";

import { draft, scope } from "./profiles.js";
import { digest } from "./candidate.js";
import { generation as searchGeneration } from "./explorer.js";
import { nativeGrant, confirmNative } from "./investigation.js";
import { changeGrant, confirmChange } from "./changeRun.js";
import { changeGeneration } from "./changeWorker.js";
export class Fleet {
  readonly ledger: Ledger;
  readonly db;
  private busy = false;
  private pruneAfter = 0;
  private seen = new Map<string, Pod>();
  ready = false;
  fault = "";
  constructor(
    readonly database: string,
    readonly api: Cluster,
    readonly image: string,
    readonly clock = Date.now,
  ) {
    this.ledger = new Ledger(database);
    this.db = this.ledger.store;
    this.db.db.exec(`
 CREATE TABLE IF NOT EXISTS leases(session TEXT PRIMARY KEY REFERENCES workers(id),task TEXT,role TEXT,gb INTEGER,name TEXT UNIQUE,generation TEXT UNIQUE,uid TEXT UNIQUE,phase TEXT,created INTEGER,expires INTEGER,skips INTEGER,lanes INTEGER,trial INTEGER,admitted INTEGER,observed INTEGER,released INTEGER,node TEXT,image TEXT,terminal TEXT);
 CREATE TABLE IF NOT EXISTS deliveries(dispatch TEXT PRIMARY KEY REFERENCES turns(message),session TEXT,sequence INTEGER,assignment TEXT,receipt TEXT,received INTEGER,UNIQUE(session,sequence));
 CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,effort TEXT,mode TEXT,started INTEGER,finished INTEGER,error TEXT);
 CREATE TABLE IF NOT EXISTS switch(id INTEGER PRIMARY KEY,enabled INTEGER);
 INSERT OR IGNORE INTO switch VALUES(1,0);
 `);
  }
  get enabled() {
    return this.db.one("SELECT enabled FROM switch")!.enabled === 1;
  }
  pause() {
    this.db.run("UPDATE switch SET enabled=0");
  }
  leases(where = "1") {
    return this.db.all(
      "SELECT * FROM leases WHERE " + where + " ORDER BY rowid",
    ) as unknown as Lease[];
  }
  lease(id: string) {
    return this.db.one(
      "SELECT * FROM leases WHERE session=?",
      id,
    ) as unknown as Lease | undefined;
  }
  finish(session: string) {
    const l = this.lease(session);
    if (!l || l.phase === "released") return;
    if (["queued", "reserved"].includes(l.phase))
      this.release(l, "not created");
    else
      this.db.run("UPDATE leases SET phase='ending' WHERE session=?", session);
  }
  // Operator-confirmed absence only for cancelled creates with no UID or delivery.
  async resolveAbsent(session: string) {
    assert(!this.enabled && !this.busy);
    const l = this.lease(session);
    assert(l && !l.uid && l.phase === "ending");
    assert(
      !this.db.one(
        "SELECT 1 FROM deliveries WHERE session=? AND (receipt IS NOT NULL OR json_extract(assignment,'$.binding.uid')!='')",
        session,
      ),
    );
    assert(!(await this.api.list()).some((p) => p.metadata.name === l.name));
    this.db.tx(() => {
      const current = this.lease(session)!;
      assert(!current.uid && current.phase === "ending" && !this.enabled);
      this.release(current, "operator confirmed absent");
    });
  }
  private release(l: Lease, reason: string) {
    this.db.run(
      "UPDATE leases SET phase='released',released=?,terminal=COALESCE(terminal,?) WHERE session=? AND released IS NULL",
      this.clock(),
      reason,
      l.session,
    );
  }
  stop(task: string, reason: string) {
    this.db.tx(() => {
      this.db.run(
        "UPDATE tasks SET state=? WHERE task=? AND state='open'",
        reason,
        task,
      );
      this.db.run(
        "UPDATE jobs SET error=?,finished=? WHERE id=? AND finished IS NULL",
        reason,
        this.clock(),
        task,
      );
      for (const row of this.db.all(
        "SELECT session FROM leases WHERE task=?",
        task,
      ))
        this.finish(String(row.session));
    });
  }
  private owner(session: string) {
    const w = this.db.one(
      "SELECT w.*,t.base,t.digest,t.effort FROM workers w JOIN tasks t ON t.task=w.task WHERE w.id=? AND w.state='ready' AND t.state='open'",
      session,
    );
    assert(w, "task closed or grant missing");
    const role = w.role as Worker["role"];
    assert.equal(w.model, JSON.stringify(model(role, String(w.effort))));
    if (String(w.scope).startsWith("change:")) {
      changeGrant(this.db, session);
      return w;
    }
    if (String(w.scope).startsWith("native:")) {
      nativeGrant(this.db, session);
      return w;
    }
    if (role !== "astra") {
      assert.equal(w.gb, grant(role, String(w.scope)).gb);
      const decision = this.db.one(
        "SELECT result FROM turns WHERE task=? AND key=? AND reply=? AND state='done' AND worker=(SELECT id FROM workers WHERE task=? AND slot='astra')",
        w.task,
        "decision/grant/" + w.slot,
        w.receipt,
        w.task,
      );
      assert(decision, "invalid grant");
      assert.deepEqual(JSON.parse(String(decision.result)).approve, {
        task: w.task,
        base: w.base,
        key: "grant/" + w.slot,
        proposal: { slot: w.slot, ...grant(role, String(w.scope)) },
      });
    }
    return w;
  }
  private turn(session: string, message: string) {
    const w = this.owner(session);
    const t = this.db.one(
      "SELECT prompt FROM turns WHERE task=? AND message=? AND worker=? AND state='uncertain'",
      w.task,
      message,
      session,
    );
    assert(t);
    const prompt = String(t.prompt),
      p = JSON.parse(prompt.slice(3));
    let attempt = message;
    if (String(w.scope).startsWith("change:")) {
      const g = changeGrant(this.db, session);
      assert(
        p.action === "change" && g.task === w.task && p.tree.digest === w.base,
      );
      return { w, prompt, attempt: g.attempt };
    }
    assert(p.action !== "change");
    if (String(w.scope).startsWith("native:")) {
      const g = nativeGrant(this.db, session);
      assert(p.action === "search" && g.task === w.task);
      assert.deepEqual(p.input, g.input);
      return { w, prompt, attempt };
    }
    if (p.action === "workspace") {
      assert(p.identity.task === w.task);
      attempt = p.identity.attempt;
      if (w.role === "flash")
        assert(w.scope === "blob:" + hash(JSON.stringify(p.files)));
      else {
        assert(
          this.db.one(
            "SELECT 1 FROM attempts WHERE task=? AND id=? AND state='active' AND (?!='developer' OR worker=?)",
            w.task,
            attempt,
            w.role,
            session,
          ),
        );
        if (p.operation === "load") {
          assert(w.role === "developer");
          assert.equal(
            digest(String(w.base), p.files),
            w.digest ?? digest(String(w.base), p.original),
          );
        } else assert.equal(w.digest, p.identity.revision);
        if (w.role !== "developer") assert.equal(w.scope, w.digest);
      }
      return { w, prompt, attempt };
    }
    if (w.role === "developer") {
      assert(
        p.action === "edit" && JSON.parse(String(w.scope)).file === p.file,
      );
      assert(
        this.db.one(
          "SELECT 1 FROM attempts WHERE task=? AND worker=? AND id=? AND state='active' AND number=?",
          w.task,
          session,
          p.attempt,
          p.number,
        ),
        "stale attempt",
      );
      attempt = p.attempt;
    } else if (w.role === "tester" || w.role === "reviewer") {
      assert(
        p.identity.task === w.task &&
          p.identity.revision === w.digest &&
          p.digest === w.digest &&
          p.action === (w.role === "tester" ? "test" : "review"),
      );
      attempt = p.identity.attempt;
      if (attempt !== "exception")
        for (const id of attempt.split("+"))
          assert(
            this.db.one(
              "SELECT 1 FROM attempts WHERE task=? AND id=? AND state='active'",
              w.task,
              id,
            ),
          );
      if (w.role === "reviewer")
        assert(
          this.db.one(
            "SELECT 1 FROM runs WHERE task=? AND digest=? AND attempt=? AND outcome IS NOT NULL",
            w.task,
            w.digest,
            attempt,
          ),
        );
    } else if (w.role === "flash")
      assert(p.action === "inspect" && w.scope === "blob:" + hash(p.text));
    return { w, prompt, attempt };
  }
  enqueue(session: string, message: string, lanes: number, trial: boolean) {
    this.db.tx(() => {
      const { w, prompt } = this.turn(session, message);
      const prior = this.lease(session);
      let generation: string = prior?.generation ?? randomUUID();
      const p = JSON.parse(prompt.slice(3));
      if (p.action === "change") {
        generation = changeGeneration(
          {
            task: String(w.task),
            session,
            role: w.role as Worker["role"],
            grant: String(w.grant_id),
            base: String(w.base),
          },
          p,
        );
      }
      if (p.action === "search") {
        assert(String(w.scope).startsWith("native:"));
        generation = searchGeneration(
          { task: String(w.task), session, grant: String(w.grant_id) },
          p.input,
        );
      }
      if (
        p.action === "workspace" &&
        this.db.one("SELECT 1 FROM sqlite_master WHERE name='project_profiles'")
      ) {
        const project = this.db.one(
          `SELECT d.request,d.scope FROM development d JOIN project_profiles p ON p.repo=json_extract(d.request,'$.repo') AND p.base=json_extract(d.request,'$.base') WHERE d.id=?`,
          w.task,
        );
        if (project) {
          const { profile } = draft(this.db, String(project.scope));
          assert(
            w.base === profile.base &&
              project.scope ===
                scope(JSON.parse(String(project.request)), profile),
          );
          assert.deepEqual(p.original, profile.files);
          if (w.role === "tester")
            assert(p.test === profile.test && p.check === profile.check);
          generation = projectGeneration(
            String(w.task),
            session,
            String(w.role),
            profile.base,
            p,
          );
        }
      }
      if (prior) {
        assert.equal(prior.generation, generation);
        return;
      }
      this.db.run(
        "INSERT INTO leases(session,task,role,gb,name,generation,phase,created,expires,skips,lanes,trial) VALUES(?,?,?,?,?,?,'queued',?,?,0,?,?)",
        session,
        w.task,
        w.role,
        w.gb,
        "oc-" + generation,
        generation,
        this.clock(),
        this.clock() + 300000,
        lanes,
        Number(trial),
      );
    });
  }
  private allocate(l: Lease, message: string, badReviews: number) {
    const { w, prompt, attempt } = this.turn(l.session, message);
    assert(w.task === l.task && w.gb === l.gb && w.role === l.role);
    const prior = this.db.one(
      "SELECT * FROM deliveries WHERE dispatch=?",
      message,
    );
    if (prior) return;
    assert(
      !this.db.one(
        "SELECT 1 FROM deliveries WHERE session=? AND receipt IS NULL",
        l.session,
      ),
    );
    const sequence =
      Number(
        this.db.one(
          "SELECT COUNT(*) AS n FROM deliveries WHERE session=?",
          l.session,
        )!.n,
      ) + 1;
    const a: Assignment = {
      binding: {
        version: 1,
        task: l.task,
        base: String(w.base),
        grant: String(w.grant_id),
        session: l.session,
        role: l.role,
        gb: l.gb,
        attempt,
        dispatch: message,
        generation: l.generation,
        input: inputDigest(prompt, badReviews),
        expires: l.expires,
        uid: l.uid ?? "",
        sequence,
      },
      prompt,
      badReviews,
    };
    assert(Buffer.byteLength(JSON.stringify(a)) <= limit);
    if (
      !l.generation.startsWith("c-") &&
      !l.generation.startsWith("n-") &&
      JSON.parse(prompt.slice(3)).action !== "workspace"
    )
      this.ledger.reserve(message, routeFor(model(l.role).id), 2);
    this.db.run(
      "INSERT INTO deliveries(dispatch,session,sequence,assignment) VALUES(?,?,?,?)",
      message,
      l.session,
      sequence,
      JSON.stringify(a),
    );
  }
  admit() {
    return this.db.tx(() => {
      if (!this.ready || !this.enabled) return;
      const choice = next(
        this.leases("phase NOT IN ('queued','released')"),
        this.leases("phase='queued'"),
      );
      if (!choice) return;
      const { lease: l, skipped } = choice;
      assert(l.expires > this.clock());
      const t = this.db.one(
        "SELECT message FROM turns WHERE worker=? AND state='uncertain'",
        l.session,
      );
      assert(t);
      const bad =
        this.db.one("SELECT mode FROM jobs WHERE id=?", l.task)?.mode ===
        "corrections"
          ? 3
          : 0;
      this.allocate(l, String(t.message), bad);
      if (skipped)
        this.db.run(
          "UPDATE leases SET skips=skips+1 WHERE session=?",
          skipped.session,
        );
      this.db.run(
        "UPDATE leases SET phase='reserved',admitted=? WHERE session=?",
        this.clock(),
        l.session,
      );
      return l.session;
    });
  }
  // Keep outcome and accounting metadata. Discard failed fixture payloads
  // after a day, only once every owned pod is gone.
  private expireFailures() {
    if (this.clock() < this.pruneAfter) return;
    this.db.tx(() => {
      for (const job of this.db.all(
        "SELECT id FROM jobs WHERE error IS NOT NULL AND finished<? AND NOT EXISTS(SELECT 1 FROM leases WHERE task=jobs.id AND released IS NULL) AND EXISTS(SELECT 1 FROM turns WHERE task=jobs.id AND prompt IS NOT NULL) LIMIT 16",
        this.clock() - 86400000,
      )) {
        this.db.run(
          "UPDATE deliveries SET assignment=NULL,receipt=NULL WHERE session IN (SELECT session FROM leases WHERE task=?)",
          job.id,
        );
        this.db.run(
          "UPDATE turns SET prompt=NULL,result=NULL WHERE task=?",
          job.id,
        );
      }
    });
    this.pruneAfter = this.clock() + 3600000;
  }
  async reconcile() {
    if (this.busy) return;
    this.busy = true;
    try {
      const pods = await this.api.list();
      const seen = new Map<string, Pod>();
      for (const p of pods) {
        const l = this.db.one(
          "SELECT * FROM leases WHERE name=?",
          p.metadata.name,
        ) as unknown as Lease;
        assert(
          l &&
            !["queued", "released", "reserved"].includes(l.phase) &&
            !seen.has(l.session),
          "foreign pod",
        );
        validatePod(l, p, this.image);
        seen.set(l.session, p);
      }
      this.seen = seen;
      for (const l of this.leases("phase!='released'")) {
        const p = seen.get(l.session);
        if (p) {
          const uid = p.metadata.uid,
            phase = p.status?.phase ?? "Pending";
          const dead =
            ["Succeeded", "Failed"].includes(phase) ||
            !!p.metadata.deletionTimestamp;
          this.db.run(
            "UPDATE leases SET uid=?,observed=COALESCE(observed,?),node=?,image=?,phase=CASE WHEN phase='ending' THEN phase ELSE 'owned' END,terminal=CASE WHEN ? THEN ? ELSE terminal END WHERE session=?",
            uid,
            this.clock(),
            p.spec.nodeName ?? null,
            p.status?.containerStatuses?.[0]?.imageID ?? null,
            Number(dead),
            phase,
            l.session,
          );
          if (dead && l.phase !== "ending") this.stop(l.task, "worker lost");
        } else if (l.uid) {
          if (l.phase !== "ending") this.stop(l.task, "worker lost");
          this.release(l, "absent");
          continue;
        }
        if (this.clock() >= l.expires && l.phase !== "ending")
          this.stop(l.task, "worker expired");
        const current = this.lease(l.session)!;
        if (current.phase === "ending" && p && !p.metadata.deletionTimestamp)
          await this.api.remove(current);
      }
      this.expireFailures();
      this.ready = true;
      this.fault = "";
      if (!this.enabled) return;
      for (;;) {
        const queued = this.leases("phase='queued'");
        if (!queued.length) break;
        try {
          if (!this.admit()) break;
        } catch (e) {
          const choice = next(
            this.leases("phase NOT IN ('queued','released')"),
            queued,
          );
          if (!choice) throw e;
          this.stop(choice.lease.task, "admission refused");
        }
      }
      for (const l of this.leases("phase='reserved'")) {
        const worker = this.db.one(
          "SELECT scope FROM workers WHERE id=?",
          l.session,
        );
        if (
          String(worker?.scope).startsWith("native:") ||
          String(worker?.scope).startsWith("change:")
        ) {
          try {
            const confirm = l.generation.startsWith("c-")
              ? confirmChange
              : confirmNative;
            await confirm(this.db, l.session, "pod/" + l.session);
          } catch {
            this.stop(l.task, "stale workspace grant");
            continue;
          }
        }
        if (
          !this.enabled ||
          !this.db.run(
            "UPDATE leases SET phase='creating' WHERE session=? AND phase='reserved'",
            l.session,
          ).changes
        )
          continue;
        try {
          const p = await this.api.create(l);
          if (p) {
            validatePod(l, p, this.image);
            this.db.run(
              "UPDATE leases SET uid=?,observed=? WHERE session=?",
              p.metadata.uid,
              this.clock(),
              l.session,
            );
          }
        } catch (e) {
          if (
            e instanceof Error &&
            /^Kubernetes POST (400|401|403|404|422|429)$/.test(e.message)
          ) {
            this.release(l, "rejected");
            this.stop(l.task, "create rejected");
          }
          throw e;
        }
      }
    } catch (e) {
      this.ready = false;
      this.fault =
        e instanceof Error ? e.message.slice(0, 80) : "reconcile failed";
      console.error(
        "reconcile",
        e instanceof assert.AssertionError ? "unsafe pod" : this.fault,
      );
      if (e instanceof assert.AssertionError) this.pause();
    } finally {
      this.busy = false;
    }
  }
  receipt(a: Assignment, r: Receipt) {
    this.db.tx(() => {
      const b = a.binding,
        l = this.lease(b.session);
      assert(l && l.uid === b.uid && l.generation === b.generation);
      const row = this.db.one(
        "SELECT * FROM deliveries WHERE dispatch=? AND session=?",
        b.dispatch,
        b.session,
      );
      assert(row && row.assignment === JSON.stringify(a));
      verifyReceipt(a, r);
      const encoded = JSON.stringify(r);
      if (row.receipt) {
        assert.equal(row.receipt, encoded, "conflicting receipt");
        return;
      }
      assert(l.phase === "owned" && this.clock() < l.expires);
      this.turn(l.session, b.dispatch);
      this.db.run(
        "UPDATE deliveries SET receipt=?,received=? WHERE dispatch=?",
        encoded,
        this.clock(),
        b.dispatch,
      );
      if (l.generation.startsWith("n-") || l.generation.startsWith("c-"))
        return;
      if (JSON.parse(a.prompt.slice(3)).action !== "workspace")
        this.ledger.settle(b.dispatch, 1);
      if (
        (l.role === "flash" &&
          JSON.parse(a.prompt.slice(3)).action !== "workspace") ||
        (l.trial && l.role === "developer")
      )
        this.finish(l.session);
    });
  }
  private async result(w: Worker, id: string, lanes: number, trial: boolean) {
    const { prompt } = this.turn(w.id, id);
    const reply = "reply_" + id;
    if (w.role === "astra" || w.role === "sol") {
      this.db.tx(() => {
        this.turn(w.id, id);
        if (!this.db.one("SELECT 1 FROM charges WHERE request=?", id))
          this.ledger.reserve(id, routeFor(model(w.role).id), 0);
      });
      const text = await scripted(w.role, prompt);
      this.ledger.settle(id, 0);
      return { id: reply, text };
    }
    this.enqueue(w.id, id, lanes, trial);
    for (;;) {
      const l = this.lease(w.id)!;
      const row = this.db.one("SELECT * FROM deliveries WHERE dispatch=?", id);
      if (row?.receipt)
        return {
          id: reply,
          text: JSON.parse(String(row.receipt)).text as string,
        };
      this.turn(w.id, id);
      assert(
        this.clock() < l.expires && !["released", "ending"].includes(l.phase),
        "session lost",
      );
      const p = this.seen.get(w.id);
      if (
        l.phase === "owned" &&
        this.ready &&
        p?.status?.phase === "Running" &&
        p.status.podIP
      ) {
        const a = this.db.tx(() => {
          if (!row)
            this.allocate(
              l,
              id,
              this.db.one("SELECT mode FROM jobs WHERE id=?", l.task)?.mode ===
                "corrections"
                ? 3
                : 0,
            );
          const a: Assignment = JSON.parse(
            String(
              this.db.one(
                "SELECT assignment FROM deliveries WHERE dispatch=?",
                id,
              )!.assignment,
            ),
          );
          assert(l.uid && (!a.binding.uid || a.binding.uid === l.uid));
          a.binding.uid = l.uid;
          this.db.run(
            "UPDATE deliveries SET assignment=? WHERE dispatch=?",
            JSON.stringify(a),
            id,
          );
          return a;
        });
        let r: Receipt;
        if (l.generation.startsWith("c-"))
          await confirmChange(this.db, w.id, "deliver/" + id);
        try {
          r = await this.api.deliver(p, a);
        } catch (e) {
          if (
            e instanceof TypeError &&
            (e.cause as NodeJS.ErrnoException)?.code === "ECONNREFUSED"
          ) {
            await wait(300);
            continue;
          }
          throw e;
        }
        if (l.generation.startsWith("c-"))
          await confirmChange(this.db, w.id, "receipt/" + id);
        this.receipt(a, r);
        continue;
      }
      await wait(150);
    }
  }
  runner(lanes = 1, trial = false): Runner {
    const finish = async (w: Worker) => this.finish(w.id);
    return {
      pods: true,
      database: this.database,
      start: async () => {},
      status: async () => "ready",
      followUp: async () => {},
      result: (w, id) => this.result(w, id, lanes, trial),
      finish,
      cancel: finish,
      cleanup: finish,
    };
  }
}
