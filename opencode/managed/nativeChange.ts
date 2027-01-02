// Controller-side state after exploration. No HTTP endpoint or production
// admission. Only the trusted adapter may provide verified events and live().
import assert from "node:assert/strict";
import { grant, TaskState, uid, type Store } from "./control.js";
import {
  begin,
  gates,
  integrate,
  record,
  validate,
  type Result,
} from "./gates.js";
import { model } from "./server.js";
import { hash } from "./project.js";
import { integrate as apply, type BuildTree, type Edit } from "./buildTree.js";
import type { Plan } from "./investigation.js";

export type Turn = Required<
  Pick<
    Plan,
    | "workspace"
    | "session"
    | "message"
    | "primary"
    | "variant"
    | "generation"
    | "project"
  >
> & { revision: string; enrollment?: string };
type Role = "developer" | "tester" | "reviewer";
type Brief = {
  sol: string;
  summary: string;
  dissent: string;
  references: string[];
};
type Tests = {
  typecheck: number;
  build: number;
  tests: number;
  logHash: string;
};
const nonempty = (s: string) =>
  typeof s === "string" && !!s.trim() && s.length <= 6000;

export class NativeChange extends TaskState {
  constructor(
    store: Store,
    readonly turn: Turn,
    readonly baseTree: BuildTree,
    private live: () => Turn,
  ) {
    const task = hash(
      JSON.stringify([turn.workspace, turn.session, turn.message]),
    );
    assert(
      turn.revision === baseTree.base && Object.values(turn).every(nonempty),
    );
    super(store, task, baseTree.digest, JSON.stringify(turn), turn.variant);
    store.db
      .exec(`CREATE TABLE IF NOT EXISTS change_brief(task TEXT,stage TEXT,sol TEXT,payload TEXT,PRIMARY KEY(task,stage));
    CREATE TABLE IF NOT EXISTS change_patch(task TEXT, attempt TEXT PRIMARY KEY, digest TEXT, edits TEXT);
    CREATE TABLE IF NOT EXISTS change_decision(task TEXT,attempt TEXT PRIMARY KEY,action TEXT,reason TEXT);`);
  }
  override open() {
    super.open();
    assert.deepEqual(
      this.live(),
      JSON.parse(String(this.current().criteria)),
      "Turn, readiness or model changed",
    );
  }
  private brief(stage: string) {
    const row = this.store.one(
      "SELECT * FROM change_brief WHERE task=? AND stage=?",
      this.task,
      stage,
    );
    assert(row, "Sol summary required");
    return JSON.parse(String(row.payload)) as Brief;
  }
  private save(stage: string, brief: Brief, refs: string[]) {
    assert(nonempty(brief.summary) && nonempty(brief.dissent));
    assert(nonempty(brief.sol) && brief.sol !== this.turn.session);
    assert.deepEqual(brief.references, refs);
    this.store.run(
      "INSERT INTO change_brief VALUES(?,?,?,?)",
      this.task,
      stage,
      brief.sol,
      JSON.stringify(brief),
    );
  }
  explored(uids: string[], brief: Brief) {
    this.open();
    assert(
      [2, 3].includes(uids.length) &&
        new Set(uids).size === uids.length &&
        uids.every(nonempty),
    );
    this.save("explore", brief, uids);
  }
  // The adapter validates the signed decision and resolves the actor from
  // the current primary tool call. Never accept an issuer from model JSON.
  authorize(
    actor: string,
    role: Role,
    slot: string,
    call: string,
    gb: number = grant(role, "change:" + this.task).gb,
  ) {
    this.open();
    assert(actor === this.turn.session && nonempty(call));
    this.brief("explore");
    assert([2, 4].includes(gb));
    assert(
      ["developer", "tester", "reviewer"].includes(role) &&
        /^[a-z0-9-]{1,48}$/.test(slot),
    );
    if (role === "developer")
      assert(
        Number(
          this.store.one(
            "SELECT count(*) n FROM workers WHERE task=? AND role='developer'",
            this.task,
          )!.n,
        ) < 3,
        "developer limit",
      );
    const scope = "change:" + this.task;
    const id = uid("ses");
    this.store.run(
      "INSERT INTO workers VALUES(?,?,?,?,?,?,?,?,?,'ready')",
      this.task,
      slot,
      id,
      role,
      JSON.stringify(model(role)),
      scope,
      gb,
      hash(JSON.stringify([this.task, slot, role, call])),
      hash(JSON.stringify([this.task, call])),
    );
    return id;
  }
  attempt(actor: string, key: string, slot: string) {
    this.open();
    assert(actor === this.turn.session && nonempty(key));
    const previous = this.store.one(
      "SELECT * FROM attempts WHERE task=? ORDER BY number DESC LIMIT 1",
      this.task,
    );
    if (previous && previous.key !== key)
      assert(
        previous.state === "failed",
        "Primary must request correction first",
      );
    return begin(this, key, slot);
  }
  private active(attempt: string) {
    this.open();
    const row = this.store.one(
      "SELECT * FROM attempts WHERE task=? AND id=? AND state='active'",
      this.task,
      attempt,
    );
    assert(row, "Stale attempt");
    return row;
  }
  candidate(worker: string, attempt: string, edits: Edit[]) {
    assert.equal(this.active(attempt).worker, worker);
    const next = apply(this.baseTree, edits);
    const old = this.store.one(
      "SELECT * FROM change_patch WHERE attempt=?",
      attempt,
    );
    if (old) assert.equal(old.digest, next.digest, "Conflicting worker reply");
    else
      this.store.run(
        "INSERT INTO change_patch VALUES(?,?,?,?)",
        this.task,
        attempt,
        next.digest,
        JSON.stringify(edits),
      );
    integrate(this, next.digest);
    return next;
  }
  private patch(attempt: string) {
    const row = this.store.one(
      "SELECT * FROM change_patch WHERE task=? AND attempt=?",
      this.task,
      attempt,
    );
    assert(
      row && row.digest === this.current().digest,
      "Missing or stale candidate",
    );
    const edits = JSON.parse(String(row.edits)) as Edit[];
    assert.equal(apply(this.baseTree, edits).digest, row.digest);
    return { edits, digest: String(row.digest) };
  }
  checked(slot: string, worker: string, r: Result, tests?: Tests) {
    this.active(r.attempt);
    const w = this.worker(slot),
      { digest, edits } = this.patch(r.attempt);
    assert(w.id === worker && (w.role === "reviewer" || w.role === "tester"));
    assert.equal(r.revision, digest);
    if (w.role === "tester") {
      assert(tests && /^[0-9a-f]{64}$/.test(tests.logHash));
      const codes = [tests.typecheck, tests.build, tests.tests];
      assert(codes.every(Number.isInteger));
      const passed = codes.every((x) => x === 0);
      assert.equal(r.outcome, passed ? "pass" : "fail");
      validate(r, this.task, r.attempt, digest, [tests.logHash]);
      const payload = JSON.stringify({
        typecheck: tests.typecheck,
        build: tests.build,
        tests: tests.tests,
        logHash: tests.logHash,
        passed,
      });
      this.store.run(
        "INSERT OR IGNORE INTO runs VALUES(?,?,?,?)",
        this.task,
        r.attempt,
        digest,
        payload,
      );
      assert.equal(
        this.store.one(
          "SELECT outcome FROM runs WHERE task=? AND attempt=? AND digest=?",
          this.task,
          r.attempt,
          digest,
        )?.outcome,
        payload,
      );
      record(this, w.role, r, [tests.logHash], r.attempt, slot);
    } else {
      assert(!tests);
      record(this, w.role, r, [hash(JSON.stringify(edits))], r.attempt, slot);
    }
  }
  feedback(attempt: string, b: Brief) {
    this.active(attempt);
    assert.equal(b.sol, this.brief("explore").sol);
    const rows = this.store.all(
      "SELECT result FROM verdicts WHERE task=? AND attempt=? AND digest=? ORDER BY role",
      this.task,
      attempt,
      this.patch(attempt).digest,
    );
    assert.equal(rows.length, 2, "Both verdicts required");
    this.save(
      attempt,
      b,
      rows.map((r) => hash(String(r.result))),
    );
  }
  decide(
    actor: string,
    attempt: string,
    action: "accept" | "correct" | "reject",
    reason: string,
  ) {
    this.store.tx(() => {
      this.active(attempt);
      assert(
        actor === this.turn.session &&
          nonempty(reason) &&
          ["accept", "correct", "reject"].includes(action),
      );
      this.brief(attempt);
      if (action === "accept") gates(this, this.patch(attempt).digest, attempt);
      this.store.run(
        "INSERT INTO change_decision VALUES(?,?,?,?)",
        this.task,
        attempt,
        action,
        reason,
      );
      this.store.run(
        "UPDATE attempts SET state=?,summary=? WHERE task=? AND id=?",
        action === "accept" ? "passed" : "failed",
        reason,
        this.task,
        attempt,
      );
      if (action !== "correct")
        this.store.run(
          "UPDATE tasks SET state=? WHERE task=?",
          action === "accept" ? "accepted" : "rejected",
          this.task,
        );
    });
  }
  accepted() {
    assert.equal(this.current().state, "accepted");
    const row = this.store.one(
      "SELECT * FROM change_decision WHERE task=? AND action='accept'",
      this.task,
    );
    assert(row);
    return {
      ...this.patch(String(row.attempt)),
      reason: String(row.reason),
      brief: this.brief(String(row.attempt)),
    };
  }
  cancel() {
    this.store.run(
      "UPDATE tasks SET state='cancelled' WHERE task=? AND state='open'",
      this.task,
    );
  }
}
