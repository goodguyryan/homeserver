// A signed native continuation needs both an approved project and a live challenge.
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { hash } from "./project.js";
import { NativeChange, type Turn } from "./nativeChange.js";
import { complete, integrate, type BuildTree, type Edit } from "./buildTree.js";
import { review } from "./changeReview.js";
import { challenge, verify, type Plan } from "./investigation.js";
import { type Store, uid } from "./control.js";
import type { Fleet } from "./fleet.js";
import type { Spend } from "./spend.js";
import type { FlashSender } from "./inference.js";
import type { Result } from "./gates.js";
import { verifyReceipt } from "./contract.js";
import { modelStep } from "./changeWorker.js";

export type ChangeOrder = {
  developerGB?: number;
  reviewerGB?: number;
  testerGB?: number;
  explored: string;
  sol: string;
  summary: string;
  dissent: string;
  tree: BuildTree;
  action: "staff" | "accept" | "reject" | "correct";
  reason: string;
  order: "parallel" | "test-first" | "review-first";
  developer: number;
  attempt?: string;
  digest?: string;
};
type Pending = {
  control: NativeChange;
  prior: string;
  edits: Edit[];
  attempt: string;
  developer: number;
  timer?: ReturnType<typeof setTimeout>;
  locked: boolean;
};
const pending = new WeakMap<Fleet, Pending>();

export function changeSchema(f: Fleet, spend: Spend) {
  for (const r of f.db.all(
    "SELECT task FROM change_ticket JOIN tasks USING(task) WHERE state='open'",
  )) {
    spend.cancel(String(r.task));
    f.stop(String(r.task), "interrupted");
  }
}
export function changeGrant(db: Store, session: string) {
  const row = db.one(
    `SELECT w.*,c.plan,c.signature,c.attempt,t.base,t.digest,a.policy
 FROM workers w JOIN change_ticket c USING(task) JOIN tasks t USING(task) JOIN allowances a ON a.id=w.task
 WHERE w.id=? AND w.state='ready' AND t.state='open' AND a.cancelled=0
 AND EXISTS (SELECT 1 FROM switch WHERE enabled=1)
 AND EXISTS (SELECT 1 FROM inference_policy WHERE state='owner')`,
    session,
  );
  assert(row && row.signature);
  const p: Plan = JSON.parse(String(row.plan)),
    signature = String(row.signature);
  verify(db, p, signature);
  const a = JSON.parse(String(row.policy)),
    d = p.change!;
  assert(p.generation && d && ["staff", "correct"].includes(d.action));
  assert(
    a.scope === row.task &&
      a.end > Date.now() &&
      a.flashCalls === 18 &&
      row.scope === "change:" + row.task &&
      row.base === d.tree.digest,
  );
  const attempt = String(row.attempt);
  const current = db.one(
    "SELECT worker,number FROM attempts WHERE task=? AND id=? AND state='active'",
    row.task,
    attempt,
  );
  assert(current);
  const role = String(row.role);
  assert(
    row.gb ===
      (role === "developer"
        ? (d.developerGB ?? 4)
        : role === "tester"
          ? (d.testerGB ?? 2)
          : (d.reviewerGB ?? 2)),
  );
  if (role === "developer")
    assert(
      current.worker === session && row.slot === "developer-" + d.developer,
    );
  else if (role === "tester")
    assert(
      row.slot === "tester-" + current.number ||
        (row.slot === "baseline" && current.number === 1),
    );
  else assert(role === "reviewer" && row.slot === "reviewer-" + current.number);
  return {
    task: String(row.task),
    signature,
    attempt,
    role,
    grant: String(row.grant_id),
    effort: a.effort,
    scope: a.scope,
    candidate: String(row.digest ?? row.base),
  };
}
export async function confirmChange(db: Store, session: string, op: string) {
  const g = changeGrant(db, session);
  await challenge(db, g.signature, op);
  assert.deepEqual(changeGrant(db, session), g);
  return g;
}
export async function sendChange(
  spend: Spend,
  flash: Pick<FlashSender, "turn">,
  task: string,
  session: string,
  id: string,
) {
  const db = spend.db,
    g = await confirmChange(db, session, "change/send/" + id);
  const row = db.one(
    `SELECT d.receipt,d.assignment FROM deliveries d JOIN leases l ON l.session=d.session JOIN provider_queue q ON q.id=d.dispatch
 WHERE d.dispatch=? AND d.session=? AND l.phase='owned' AND l.task=? AND q.op='change' AND q.state='sending' AND d.sequence BETWEEN 1 AND 35 AND d.sequence%2=1`,
    id,
    session,
    task,
  );
  assert(
    row && g.task === task && (g.role === "developer" || g.role === "reviewer"),
  );
  const receipt = JSON.parse(String(row.receipt)),
    assignment = JSON.parse(String(row.assignment));
  verifyReceipt(assignment, receipt);
  const b = receipt.binding;
  assert(
    b.task === task &&
      b.session === session &&
      b.dispatch === id &&
      b.grant === g.grant &&
      b.attempt === g.attempt &&
      b.role === g.role,
  );
  const { ask } = JSON.parse(receipt.text);
  assert(
    ask &&
      modelStep(g.role, JSON.parse(assignment.prompt.slice(3))).ask === ask,
  );
  const answer = await flash.turn(
    {
      id,
      session,
      role: g.role,
      run: task,
      scope: g.scope,
      effort: g.effort,
      grant: g.grant,
      candidate: g.candidate,
    },
    ask,
  );
  await confirmChange(db, session, "change/receive/" + id);
  return answer;
}

function finish(f: Fleet, spend: Spend, item: Pending, reason: string) {
  clearTimeout(item.timer);
  spend.cancel(item.control.task);
  f.stop(item.control.task, reason);
  spend.stop("paused");
  pending.delete(f);
}

export async function runChange(
  f: Fleet,
  spend: Spend,
  p: Plan,
  signature: string,
  signal: AbortSignal,
) {
  const db = f.db,
    d = p.change!;
  verify(db, p, signature, true);
  signal.throwIfAborted();
  assert(
    p.workspace &&
      p.tree &&
      p.generation &&
      p.enrollment &&
      p.objective?.trim() &&
      p.objective.length <= 1500,
  );
  const recipe = JSON.parse(
    String(
      db.one(
        "SELECT recipe FROM native_enrollment WHERE workspace=? AND project=? AND enrollment=?",
        p.workspace,
        p.project,
        p.enrollment,
      )!.recipe,
    ),
  );
  for (const gb of [d.developerGB, d.testerGB, d.reviewerGB])
    assert(gb === undefined || [2, 4].includes(gb));
  assert(
    d.tree.base === p.tree.revision &&
      complete(d.tree.base, d.tree.files).digest === d.tree.digest,
  );
  assert(
    Object.keys(d.tree.files).length ===
      Object.keys(p.tree.files).length + p.tree.omitted,
  );
  for (const [path, text] of Object.entries(p.tree.files))
    assert.equal(d.tree.files[path], text);
  const row = db.one(
    "SELECT * FROM native_turn JOIN tasks USING(task) WHERE task=? AND state='investigated'",
    d.explored,
  );
  assert(row);
  const prev: Plan = JSON.parse(String(row.plan));
  const { change, call, issued, ...rest } = p;
  assert.deepEqual({ ...rest, call: prev.call, issued: prev.issued }, prev);
  assert(
    call !== prev.call &&
      change &&
      d.sol !== p.session &&
      d.reason.trim() &&
      d.reason.length <= 1000,
  );
  assert(
    ["staff", "correct", "reject", "accept"].includes(d.action) &&
      ["parallel", "test-first", "review-first"].includes(d.order),
  );
  assert([1, 2, 3].includes(d.developer));
  const turn: Turn = {
    workspace: p.workspace,
    enrollment: p.enrollment,
    session: p.session,
    message: p.message,
    primary: p.primary,
    variant: p.variant,
    generation: p.generation,
    project: p.project,
    revision: p.tree.revision,
  };
  let item = pending.get(f);
  assert(
    !item?.locked &&
      f.enabled &&
      f.ready &&
      !f.fault &&
      db.one("SELECT 1 FROM inference_policy WHERE state='paused'"),
  );
  assert(
    !db.one(
      "SELECT 1 FROM native_runs JOIN tasks USING(task) WHERE state='open'",
    ) &&
      !db.one("SELECT 1 FROM development WHERE state IN ('queued','running')"),
  );
  if (!item) {
    assert(d.action === "staff" && d.developer === 1);
    let edits: Edit[] = [];
    if (p.revises) {
      const prior = db.one(
        `SELECT t.criteria,cp.edits FROM tasks t JOIN change_decision cd USING(task)
        JOIN change_patch cp ON cp.task=t.task AND cp.attempt=cd.attempt
        WHERE t.task=? AND t.state='accepted' AND cd.action='accept' AND t.base=? AND t.digest=? AND cp.digest=t.digest`,
        p.revises.task,
        d.tree.digest,
        p.revises.digest,
      );
      assert(prior, "Missing verified parent");
      const identity = JSON.parse(String(prior.criteria));
      assert(identity.message !== turn.message);
      assert.deepEqual(
        { ...identity, message: turn.message },
        turn,
        "Stale parent",
      );
      edits = JSON.parse(String(prior.edits));
      assert.equal(integrate(d.tree, edits).digest, p.revises.digest);
    }
    const uids = db
      .all(
        "SELECT uid FROM leases WHERE task=? AND phase='released' ORDER BY rowid",
        d.explored,
      )
      .map((r) => String(r.uid));
    assert(uids.length === prev.questions.length);
    const control = db.tx(() => {
      const c = new NativeChange(db, turn, d.tree, () => turn);
      c.explored(uids, {
        sol: d.sol,
        summary: d.summary,
        dissent: d.dissent,
        references: uids,
      });
      db.run(
        "INSERT INTO change_ticket VALUES(?,?,?,NULL)",
        c.task,
        JSON.stringify(p),
        signature,
      );
      spend.approve({
        id: c.task,
        scope: c.task,
        start: Date.now(),
        end: Date.now() + 600000,
        effort:
          p.variant === "low" || p.variant === "high" ? p.variant : "medium",
        kind: "managed",
        calls: 18,
        flashCalls: 18,
        fen: null,
        approval: "change/" + p.message,
      });
      return c;
    });
    item = {
      control,
      edits,
      attempt: "",
      prior: d.explored,
      developer: 1,
      locked: false,
    };
    pending.set(f, item);
  } else {
    assert(
      d.action !== "staff" &&
        item.prior === d.explored &&
        item.attempt === d.attempt &&
        item.control.current().digest === d.digest,
    );
    assert.deepEqual(item.control.turn, turn);
    assert.equal(item.control.baseTree.digest, d.tree.digest);
  }
  const work = item,
    c = work.control,
    task = c.task;
  clearTimeout(work.timer);
  work.locked = true;
  const cancel = () => {
    if (pending.get(f) === work) finish(f, spend, work, "cancelled");
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (d.action !== "staff") {
      const refs = db
        .all(
          "SELECT result FROM verdicts WHERE task=? AND attempt=? ORDER BY role",
          task,
          work.attempt,
        )
        .map((r) => hash(String(r.result)));
      c.feedback(work.attempt, {
        sol: d.sol,
        summary: d.summary,
        dissent: d.dissent,
        references: refs,
      });
      c.decide(p.session, work.attempt, d.action, d.reason);
      if (d.action !== "correct") {
        const result =
          d.action === "accept"
            ? { ...review(c), edits: work.edits }
            : { rejected: d.reason };
        finish(f, spend, work, d.action);
        return { task, ...result };
      }
    }
    assert(
      db.run("UPDATE inference_policy SET state='owner' WHERE state='paused'")
        .changes === 1 && spend.active(task),
    );
    const developer = "developer-" + d.developer;
    const staff = (role: "developer" | "reviewer" | "tester", slot: string) =>
      c.authorize(
        p.session,
        role,
        slot,
        p.call + "/" + slot,
        role === "developer"
          ? (d.developerGB ?? 4)
          : role === "tester"
            ? (d.testerGB ?? 2)
            : (d.reviewerGB ?? 2),
      );
    if (d.action === "staff" || d.developer !== work.developer) {
      if (d.action === "correct") {
        assert(d.developer === work.developer + 1);
        f.finish(c.worker("developer-" + work.developer).id);
      }
      staff("developer", developer);
      work.developer = d.developer;
    }
    assert(
      db.one("SELECT gb FROM workers WHERE id=?", c.worker(developer).id)
        ?.gb === (d.developerGB ?? 4),
      "Changing a live developer profile requires a new session",
    );
    const attempt = c.attempt(p.session, p.call, developer);
    assert(attempt !== work.attempt);
    work.attempt = attempt;
    db.run(
      "UPDATE change_ticket SET plan=?,signature=?,attempt=? WHERE task=?",
      JSON.stringify(p),
      signature,
      attempt,
      task,
    );
    const number = Number(
      db.one("SELECT number FROM attempts WHERE id=?", attempt)!.number,
    );
    const tester = "tester-" + number,
      reviewer = "reviewer-" + number;
    staff("tester", tester);
    staff("reviewer", reviewer);
    const run = async (slot: string, edits: Edit[]) => {
      const worker = c.worker(slot),
        session = worker.id;
      let answer: string | undefined;
      let observation: string | undefined;
      for (let n = 1; n <= (worker.role === "developer" ? 16 : 2); n++) {
        signal.throwIfAborted();
        const id = uid("msg");
        const prompt =
          "P2:" +
          JSON.stringify({
            action: "change",
            recipe,
            observation,
            tree: d.tree,
            edits,
            goal: p.objective + "\n" + d.reason,
            answer,
          });
        db.run(
          "INSERT INTO turns VALUES(?,?,?,?,?,NULL,NULL,'uncertain')",
          task,
          attempt + "/" + slot + "/" + n,
          session,
          id,
          prompt,
        );
        const result = await f.runner().result(worker, id);
        await confirmChange(db, session, "change/result/" + id);
        signal.throwIfAborted();
        db.run(
          "UPDATE turns SET reply=?,result=?,state='done' WHERE message=?",
          result.id,
          result.text,
          id,
        );
        const value = JSON.parse(result.text);
        if (worker.role === "developer" && (value.run || value.observation)) {
          assert(n % 2 === 0 && n < 16);
          edits = value.edits;
          observation = JSON.stringify({
            previous: JSON.parse(answer!),
            output: value.observation ?? value.result,
            staged: edits.map((e) => e.path),
          }).slice(-6000);
          answer = undefined;
          continue;
        }
        if (!value.ask) {
          if (worker.role !== "developer") f.finish(session);
          return value;
        }
        assert(worker.role !== "tester" && n % 2 === 1);
        if (worker.role === "developer")
          assert(
            Number(
              db.one(
                "SELECT count(*) n FROM provider_queue WHERE task=? AND op='change'",
                task,
              )!.n,
            ) < 17,
            "Reserve final review under the existing 18-send cap",
          );
        db.run(
          "INSERT INTO provider_queue VALUES(?,?,?,'change','queued',NULL,NULL,?)",
          id,
          task,
          session,
          Date.now(),
        );
        for (;;) {
          await wait(80, undefined, { signal });
          const q = db.one(
            "SELECT state,result,at FROM provider_queue WHERE id=?",
            id,
          )!;
          if (q.state === "done") {
            answer = String(q.result);
            break;
          }
          assert(
            ["queued", "sending"].includes(String(q.state)) &&
              Date.now() - Number(q.at) < 80000 &&
              spend.active(task),
          );
        }
      }
      throw Error("Missing worker result");
    };
    let baseline;
    if (number === 1) {
      staff("tester", "baseline");
      baseline = await run("baseline", []);
      assert(
        [baseline.typecheck, baseline.build, baseline.tests].every(
          (x) => x >= 0,
        ),
        "Baseline could not execute",
      );
    }
    const patch = await run(developer, work.edits);
    const candidate = c.candidate(c.worker(developer).id, attempt, patch.edits);
    assert.equal(candidate.digest, patch.digest);
    work.edits = patch.edits;
    const verifyRole = async (slot: string) => {
      const value = await run(slot, work.edits);
      const test = slot === tester;
      const issues: string[] = test
        ? [value.typecheck, value.build, value.tests].every((x) => x === 0)
          ? []
          : ["Project checks failed"]
        : value.issues;
      const verdict: Result = {
        task,
        attempt,
        revision: value.digest,
        outcome: issues.length ? "fail" : "pass",
        issues,
        evidence: [test ? value.logHash : value.patchHash],
        next: "Send to Sol",
      };
      c.checked(slot, c.worker(slot).id, verdict, test ? value : undefined);
      return {
        role: test ? "tester" : "reviewer",
        uid: f.lease(c.worker(slot).id)!.uid,
        verdict,
        summary: value.summary,
      };
    };
    const checks = [];
    if (d.order === "parallel")
      checks.push(
        ...(await Promise.all([verifyRole(tester), verifyRole(reviewer)])),
      );
    else
      for (const slot of d.order === "test-first"
        ? [tester, reviewer]
        : [reviewer, tester])
        checks.push(await verifyRole(slot));
    await confirmChange(db, c.worker(developer).id, "change/return/" + attempt);
    signal.throwIfAborted();
    db.run("UPDATE change_ticket SET signature=NULL WHERE task=?", task);
    spend.stop("paused");
    work.locked = false;
    work.timer = setTimeout(cancel, 90000);
    work.timer.unref();
    return {
      task,
      attempt,
      digest: candidate.digest,
      edits: work.edits,
      baseline,
      checks,
      developer: f.lease(c.worker(developer).id)!.uid,
    };
  } catch (e) {
    cancel();
    throw e;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
