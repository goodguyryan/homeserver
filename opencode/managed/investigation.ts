import assert from "node:assert/strict";
import {
  randomUUID,
  createHmac,
  randomInt,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { createServer } from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import { body, type Receipt } from "./contract.js";
import type { Fleet } from "./fleet.js";
import { uid, type Store } from "./control.js";
import { model, models } from "./server.js";
import type { FlashSender } from "./inference.js";
import type { Spend } from "./spend.js";
import { hash } from "./project.js";
import { digest, type Snapshot } from "./snapshot.js";
import { sample, checkQuestions, type Report } from "./explorer.js";
import { runChange, type ChangeOrder, changeSchema } from "./changeRun.js";

export type Plan = {
  enrollment?: string;
  explorerGB?: number;
  keep?: { task: string; digest: string };
  objective?: string;
  revises?: { task: string; digest: string };
  change?: ChangeOrder;
  generation?: string;
  workspace?: string;
  tree?: Snapshot;
  issued?: number;
  project: string;
  session: string;
  message: string;
  call: string;
  primary: string;
  variant: string;
  questions: string[];
  base: string;
};
const mac = (key: string, data: string) =>
  createHmac("sha256", key).update(data).digest("hex");
export function schema(db: Store) {
  db.db
    .exec(`CREATE TABLE IF NOT EXISTS native_enrollment(workspace TEXT REFERENCES native_workspace(id),project TEXT,enrollment TEXT UNIQUE,recipe TEXT NOT NULL,PRIMARY KEY(workspace,project));
 CREATE TABLE IF NOT EXISTS change_ticket(task TEXT PRIMARY KEY, plan TEXT, signature TEXT, attempt TEXT);
 CREATE TABLE IF NOT EXISTS native_sample(id TEXT PRIMARY KEY,port INTEGER,secret TEXT,expires INTEGER);
 CREATE TABLE IF NOT EXISTS native_plan(task TEXT PRIMARY KEY,project TEXT REFERENCES native_sample(id),primary_model TEXT,plan TEXT,signature TEXT,UNIQUE(project,primary_model),UNIQUE(project,plan));
 CREATE TABLE IF NOT EXISTS native_workspace(id TEXT PRIMARY KEY,secret TEXT,providers TEXT,enabled INTEGER);
 CREATE TABLE IF NOT EXISTS native_proof(nonce TEXT PRIMARY KEY,signature TEXT,operation TEXT,expires INTEGER,answer TEXT);
 CREATE TABLE IF NOT EXISTS native_turn(task TEXT PRIMARY KEY,project TEXT,primary_model TEXT,plan TEXT,signature TEXT,session TEXT,message TEXT,UNIQUE(session,message));
 CREATE VIEW IF NOT EXISTS native_runs AS SELECT * FROM native_plan UNION ALL SELECT task,project,primary_model,plan,signature FROM native_turn;`);
}
// Only the operator can create a short-lived sample. One run per selected model.
export function provision(db: Store) {
  schema(db);
  const project = randomUUID(),
    secret = randomBytes(32).toString("hex"),
    port = randomInt(10000, 60000),
    files = sample(port);
  db.run(
    "INSERT INTO native_sample VALUES(?,?,?,?)",
    project,
    port,
    secret,
    Date.now() + 3600000,
  );
  return { project, secret, files, base: hash(JSON.stringify(files)) };
}
// Operator-only bootstrap. The secret goes to host state outside the Git roots.
export function enableWorkspace(db: Store, providers = ["openai"]) {
  schema(db);
  const workspace = randomUUID(),
    secret = randomBytes(32).toString("hex");
  assert(providers.length && providers.every((p) => /^[a-z0-9_-]+$/.test(p)));
  db.run(
    "INSERT INTO native_workspace VALUES(?,?,?,1)",
    workspace,
    secret,
    JSON.stringify(providers),
  );
  return { workspace, secret };
}
export function verify(db: Store, p: Plan, signature: string, admit = false) {
  assert(
    /^ses_[a-zA-Z0-9]+$/.test(p.session) &&
      /^msg_[a-zA-Z0-9]+$/.test(p.message) &&
      typeof p.call === "string" &&
      p.call &&
      p.call.length <= 256,
  );
  if (p.keep) assert(p.questions.length === 0 && !p.change && !p.objective);
  else checkQuestions(p.questions);
  assert([2, 4].includes(p.explorerGB ?? 2));
  if (
    p.keep ||
    p.change ||
    p.objective !== undefined ||
    p.tree?.development ||
    p.enrollment !== undefined
  ) {
    assert(
      p.workspace &&
        p.generation &&
        p.tree?.development &&
        p.enrollment &&
        /^[a-f0-9-]{36}$/.test(p.enrollment),
    );
    assert(
      db.one(
        "SELECT 1 FROM native_enrollment WHERE workspace=? AND project=? AND enrollment=?",
        p.workspace,
        p.project,
        p.enrollment,
      ),
      "Development is not enabled for this commit",
    );
  }
  if (p.workspace !== undefined) {
    const row = db.one(
      "SELECT * FROM native_workspace WHERE id=? AND enabled=1",
      p.workspace,
    );
    assert(
      row &&
        timingSafeEqual(
          Buffer.from(signature),
          Buffer.from(mac(String(row.secret), JSON.stringify(p))),
        ),
    );
    assert(
      p.issued && Math.abs(Date.now() - p.issued) < (admit ? 60000 : 270000),
    );
    if (p.generation !== undefined)
      assert(/^[a-f0-9-]{36}\/[a-f0-9-]{36}$/.test(p.generation));
    assert(
      /^[a-z0-9_-]+\/[\w.-]+$/i.test(p.primary) &&
        JSON.parse(String(row.providers)).includes(p.primary.split("/")[0]) &&
        /^[\w.-]{1,64}$/.test(p.variant),
    );
    assert(
      p.tree && p.project === p.tree.repository && digest(p.tree) === p.base,
    );
    return { source: { tree: p.tree }, secret: String(row.secret) };
  }
  assert(!p.tree);
  const row = db.one(
    "SELECT * FROM native_sample WHERE id=? AND expires>?",
    p.project,
    Date.now(),
  );
  assert(
    row &&
      timingSafeEqual(
        Buffer.from(signature),
        Buffer.from(mac(String(row.secret), JSON.stringify(p))),
      ),
  );
  assert(
    [models.astra, models.sol].includes(p.primary) &&
      ["low", "medium", "high", "default"].includes(p.variant),
  );
  const port = Number(row.port);
  assert(p.base === hash(JSON.stringify(sample(port))));
  return { source: { port }, secret: String(row.secret) };
}
// Re-check the signed primary tool call at lease admission and before every send.
export function nativeGrant(db: Store, session: string) {
  const r = db.one(
    `SELECT n.*,w.gb,w.slot,w.model,w.grant_id,w.scope,t.base,t.effort,a.policy
 FROM native_runs n JOIN workers w ON w.task=n.task JOIN tasks t ON t.task=n.task
 JOIN allowances a ON a.id=n.task WHERE w.id=? AND w.state='ready' AND w.role='flash' AND t.state='open'
 AND a.cancelled=0 AND EXISTS(SELECT 1 FROM switch WHERE enabled=1) AND EXISTS(SELECT 1 FROM inference_policy WHERE state='owner')`,
    session,
  );
  assert(r);
  const p: Plan = JSON.parse(String(r.plan)),
    { source } = verify(db, p, String(r.signature)),
    policy = JSON.parse(String(r.policy));
  const scope = hash(String(r.plan));
  assert(
    r.gb === (p.explorerGB ?? 2) &&
      r.base === p.base &&
      r.primary_model === p.primary &&
      r.model === JSON.stringify(model("flash")) &&
      r.scope === "native:" + scope &&
      policy.scope === scope &&
      policy.end > Date.now() &&
      policy.flashCalls === 2 * p.questions.length &&
      /^explore-[012]$/.test(String(r.slot)),
  );
  const question = p.questions[Number(String(r.slot).at(-1))];
  assert(
    question && r.grant_id === hash(JSON.stringify([scope, session, question])),
  );
  return {
    task: String(r.task),
    signature: p.generation ? String(r.signature) : undefined,
    scope,
    grant: String(r.grant_id),
    effort: String(r.effort),
    candidate: p.base,
    input: { question, ...source },
  };
}
// The sender and controller share SQLite, not a process. Only the active
// request can answer a new challenge. A saved signed plan cannot do so.
export async function challenge(
  db: Store,
  signature: string,
  operation: string,
  signal?: AbortSignal,
) {
  const nonce = randomUUID(),
    expires = Date.now() + 8000;
  db.run(
    "INSERT INTO native_proof VALUES(?,?,?,?,NULL)",
    nonce,
    signature,
    operation,
    expires,
  );
  try {
    while (Date.now() < expires) {
      signal?.throwIfAborted();
      const row = db.one(
        "SELECT answer FROM native_proof WHERE nonce=?",
        nonce,
      );
      assert(row, "Lost workspace challenge");
      if (row.answer) return;
      await wait(30, undefined, { signal });
    }
    throw Error("Stale workspace grant");
  } finally {
    db.run("DELETE FROM native_proof WHERE nonce=?", nonce);
  }
}

export async function confirmNative(
  db: Store,
  session: string,
  operation: string,
) {
  const { signature } = nativeGrant(db, session);
  if (signature) await challenge(db, signature, operation);
  return nativeGrant(db, session);
}
// Send exactly the pod's requested model step, once, through the existing sender.
export async function nativeSend(
  spend: Spend,
  flash: Pick<FlashSender, "turn">,
  task: string,
  session: string,
  id: string,
) {
  const db = spend.db,
    g = await confirmNative(db, session, "send/" + id);
  const row = db.one(
    `SELECT d.receipt FROM deliveries d JOIN leases l ON l.session=d.session JOIN provider_queue q ON q.id=d.dispatch
 WHERE d.dispatch=? AND d.session=? AND l.phase='owned' AND l.task=? AND q.op='search' AND q.state='sending' AND d.sequence IN (1,2)`,
    id,
    session,
    task,
  );
  assert(row && task === g.task);
  const receipt: Receipt = JSON.parse(String(row.receipt)),
    b = receipt.binding;
  assert(
    b.session === session &&
      b.task === task &&
      b.dispatch === id &&
      b.grant === g.grant &&
      hash(receipt.text) === receipt.output,
  );
  const { ask } = JSON.parse(receipt.text);
  assert(JSON.parse(ask).question === g.input.question);
  const result = await flash.turn(
    {
      id,
      session,
      role: "flash",
      run: task,
      scope: g.scope,
      effort: g.effort,
      grant: g.grant,
      candidate: g.candidate,
    },
    ask,
  );
  await confirmNative(db, session, "receive/" + id);
  return result;
}
export async function investigate(
  f: Fleet,
  spend: Spend,
  p: Plan,
  signature: string,
  signal: AbortSignal,
) {
  const db = f.db,
    task = randomUUID(),
    scope = hash(JSON.stringify(p)),
    start = Date.now(),
    effort = p.variant === "low" || p.variant === "high" ? p.variant : "medium";

  signal.throwIfAborted();
  const { source, secret } = verify(db, p, signature, true);
  const wasEnabled = f.enabled;
  db.tx(() => {
    assert(
      f.ready &&
        !f.fault &&
        !db.one(
          "SELECT 1 FROM development WHERE state IN ('queued','running')",
        ) &&
        !db.one(
          "SELECT 1 FROM change_ticket JOIN tasks USING(task) WHERE state='open'",
        ) &&
        !db.one(
          "SELECT 1 FROM native_runs JOIN tasks USING(task) WHERE state='open'",
        ),
    );
    assert(
      !db.one(
        "SELECT 1 FROM native_runs WHERE json_extract(plan,'$.session')=? AND json_extract(plan,'$.message')=?",
        p.session,
        p.message,
      ),
    );
    if (p.workspace) {
      assert(f.enabled, "Worker pool paused");
      db.run(
        "INSERT INTO native_turn VALUES(?,?,?,?,?,?,?)",
        task,
        p.project,
        p.primary,
        JSON.stringify(p),
        signature,
        p.session,
        p.message,
      );
    } else
      db.run(
        "INSERT INTO native_plan VALUES(?,?,?,?,?)",
        task,
        p.project,
        p.primary,
        JSON.stringify(p),
        signature,
      );
    assert(
      db.run(
        "UPDATE inference_policy SET state='owner',zone='Asia/Singapore',funding=NULL WHERE state IN ('paused','owner')",
      ).changes,
    );
    if (!p.workspace) db.run("UPDATE switch SET enabled=1");
    db.run(
      "INSERT INTO tasks(task,base,criteria,effort) VALUES(?,?,?,?)",
      task,
      p.base,
      "native",
      effort,
    );
    const calls = 2 * p.questions.length;
    spend.approve({
      id: task,
      scope,
      kind: "managed",
      start,
      end: start + 200000,
      effort,
      calls,
      flashCalls: calls,
      fen: null,
      approval: "native/" + p.message,
    });
  });
  const cancel = () => {
    spend.cancel(task);
    f.stop(task, "cancelled");
  };
  signal.addEventListener("abort", cancel, { once: true });
  let outcome = "blocked";
  try {
    const reports = await Promise.all(
      p.questions.map(async (question, i) => {
        const slot = "explore-" + i,
          session = uid("ses"),
          grant = hash(JSON.stringify([scope, session, question]));
        db.run(
          "INSERT INTO workers VALUES(?,?,?,'flash',?,?,?,?,?, 'ready')",
          task,
          slot,
          session,
          JSON.stringify(model("flash")),
          "native:" + scope,
          p.explorerGB ?? 2,
          grant,
          hash(signature + slot),
        );
        let answer: string | undefined;
        const w = { id: session, role: "flash" as const, effort };
        const runner = f.runner();
        for (let n = 1; n <= 3; n++) {
          signal.throwIfAborted();
          const id = uid("msg"),
            prompt =
              "P2:" +
              JSON.stringify({
                action: "search",
                input: { question, ...source },
                answer,
              });
          db.run(
            "INSERT INTO turns VALUES(?,?,?,?,?,NULL,NULL,'uncertain')",
            task,
            slot + "/" + n,
            session,
            id,
            prompt,
          );
          const result = await runner.result(w, id);
          nativeGrant(db, session);
          signal.throwIfAborted();
          db.run(
            "UPDATE turns SET reply=?,result=?,state='done' WHERE message=?",
            result.id,
            result.text,
            id,
          );
          if (n === 3) {
            const report: Report = JSON.parse(result.text).report;
            f.finish(session);
            return { question, uid: f.lease(session)!.uid, report };
          }
          db.run(
            "INSERT INTO provider_queue VALUES(?,?,?,'search','queued',NULL,NULL,?)",
            id,
            task,
            session,
            Date.now(),
          );
          for (;;) {
            await wait(100, undefined, { signal });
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
                Date.now() - Number(q.at) < 90000 &&
                spend.active(task),
            );
          }
        }
        throw Error("incomplete search");
      }),
    );
    assert(
      reports.every((x) => x.uid) &&
        new Set(reports.map((x) => x.uid)).size === reports.length,
    );
    while (
      db.one("SELECT 1 FROM leases WHERE task=? AND released IS NULL", task)
    ) {
      assert(Date.now() - start < 200000);
      await wait(100, undefined, { signal });
    }
    signal.throwIfAborted();
    assert(
      f.enabled &&
        spend.active(task) &&
        db.one("SELECT 1 FROM inference_policy WHERE state='owner'"),
    );
    verify(db, p, signature);
    outcome = "investigated";
    const result = JSON.stringify({
      task,
      reports,
      revision: p.tree?.revision,
      base: p.base,
    });
    return { result, signature: mac(secret, signature + result) };
  } finally {
    signal.removeEventListener("abort", cancel);
    spend.cancel(task);
    f.stop(task, outcome);
    spend.stop("paused");
    if (!wasEnabled) f.pause();
  }
}
export function nativeServer(
  f: Fleet,
  spend: Spend,
  stockFixture = false,
  cache?: string,
) {
  schema(f.db);
  changeSchema(f, spend);
  f.db.run("DELETE FROM native_proof");
  const live = new Map<string, string>();
  for (const r of f.db.all(
    "SELECT task FROM native_runs JOIN tasks USING(task) WHERE state='open'",
  )) {
    spend.cancel(String(r.task));
    f.stop(String(r.task), "interrupted");
  }
  return createServer(async (req, res) => {
    const stop = new AbortController();
    res.once("close", () => stop.abort());
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(205000)]);
    let timer: ReturnType<typeof setInterval> | undefined;
    let owner: string | undefined;
    try {
      assert(
        req.method === "POST" &&
          req.headers["content-type"] === "application/json",
      );
      if (req.url === "/confirm") {
        const { nonce, answer } = await body(req, 512);
        const row = f.db.one(
          "SELECT * FROM native_proof WHERE nonce=? AND answer IS NULL AND expires>?",
          nonce,
          Date.now(),
        );
        assert(row && live.has(String(row.signature)));
        const key = live.get(String(row.signature));
        assert(
          key &&
            answer ===
              mac(
                String(key),
                JSON.stringify([row.signature, nonce, row.operation]),
              ),
        );
        f.db.run(
          "UPDATE native_proof SET answer=? WHERE nonce=?",
          answer,
          nonce,
        );
        res.writeHead(204).end();
        return;
      }
      assert(req.url === "/investigate");
      const { plan, signature } = await body(
        req,
        cache ? 20 * 1024 * 1024 : 320 * 1024,
      );
      if (plan.change || plan.keep || plan.objective !== undefined)
        assert(cache && !stockFixture && plan.workspace && plan.generation);
      if (
        plan.workspace &&
        !(stockFixture && req.socket.localAddress === "127.0.0.1")
      ) {
        const { secret } = verify(f.db, plan, signature, true);
        assert(plan.generation && !live.has(signature));
        owner = signature;
        live.set(signature, secret);
        res.writeHead(200, { "content-type": "application/x-ndjson" });
        const sent = new Set<string>();
        timer = setInterval(() => {
          for (const row of f.db.all(
            "SELECT nonce,operation FROM native_proof WHERE signature=? AND answer IS NULL",
            signature,
          )) {
            if (sent.has(String(row.nonce))) continue;
            sent.add(String(row.nonce));
            res.write(JSON.stringify(row) + "\n");
          }
        }, 40);
        await challenge(f.db, signature, plan.workspace + "/admit", signal);
      }
      if (plan.keep) {
        assert(
          owner &&
            f.enabled &&
            f.ready &&
            !f.fault &&
            f.db.one("SELECT 1 FROM inference_policy WHERE state='paused'"),
        );
        verify(f.db, plan, signature, true);
        const record = f.db.one(
          "SELECT criteria FROM tasks JOIN change_ticket USING(task) WHERE task=? AND state='accepted' AND digest=?",
          plan.keep.task,
          plan.keep.digest,
        );
        assert(record);
        const prior = JSON.parse(String(record.criteria));
        assert(prior.message !== plan.message);
        assert.deepEqual(
          { ...prior, message: plan.message },
          {
            workspace: plan.workspace,
            enrollment: plan.enrollment,
            session: plan.session,
            message: plan.message,
            primary: plan.primary,
            variant: plan.variant,
            generation: plan.generation,
            project: plan.project,
            revision: plan.tree.revision,
          },
        );
        const result = JSON.stringify(plan.keep);
        res.end(
          JSON.stringify({
            result,
            signature: mac(live.get(owner)!, signature + result),
          }) + "\n",
        );
        return;
      }
      const result = plan.change
        ? await (async () => {
            assert(owner && live.has(owner));
            const result = JSON.stringify(
              await runChange(f, spend, plan, signature, signal),
            );
            return {
              result,
              signature: mac(live.get(owner)!, signature + result),
            };
          })()
        : await investigate(f, spend, plan, signature, signal);
      if (owner) {
        res.end(JSON.stringify(result) + "\n");
        return;
      }
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify(result));
    } catch {
      const policy = f.db.one("SELECT state FROM inference_policy")?.state;
      const reason =
        !f.enabled || policy === "suspended" || policy === "disabled"
          ? "paused"
          : !f.ready || f.fault
            ? "unavailable"
            : f.db.one(
                  "SELECT 1 FROM native_runs JOIN tasks USING(task) WHERE state='open'",
                )
              ? "busy"
              : "rejected";
      if (res.headersSent) res.end(JSON.stringify({ error: reason }) + "\n");
      else res.writeHead(409).end(reason);
    } finally {
      clearInterval(timer);
      if (owner) {
        live.delete(owner);
        f.db.run("DELETE FROM native_proof WHERE signature=?", owner);
      }
    }
  });
}
