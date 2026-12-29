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
import { sample, checkQuestions, type Report } from "./explorer.js";

export type Plan = {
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
    .exec(`CREATE TABLE IF NOT EXISTS native_sample(id TEXT PRIMARY KEY,port INTEGER,secret TEXT,expires INTEGER);
 CREATE TABLE IF NOT EXISTS native_plan(task TEXT PRIMARY KEY,project TEXT REFERENCES native_sample(id),primary_model TEXT,plan TEXT,signature TEXT,UNIQUE(project,primary_model),UNIQUE(project,plan));`);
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
function verify(db: Store, p: Plan, signature: string) {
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
  assert(
    /^ses_[a-zA-Z0-9]+$/.test(p.session) &&
      /^msg_[a-zA-Z0-9]+$/.test(p.message) &&
      p.call,
  );
  checkQuestions(p.questions);
  const port = Number(row.port);
  assert(p.base === hash(JSON.stringify(sample(port))));
  return { port, secret: String(row.secret) };
}
// Re-check the signed primary tool call at lease admission and before every send.
export function nativeGrant(db: Store, session: string) {
  const r = db.one(
    `SELECT n.*,w.slot,w.model,w.grant_id,w.scope,t.base,t.effort,a.policy
 FROM native_plan n JOIN workers w ON w.task=n.task JOIN tasks t ON t.task=n.task
 JOIN allowances a ON a.id=n.task WHERE w.id=? AND w.state='ready' AND w.role='flash' AND w.gb=2 AND t.state='open'
 AND a.cancelled=0 AND EXISTS(SELECT 1 FROM switch WHERE enabled=1) AND EXISTS(SELECT 1 FROM inference_policy WHERE state='owner')`,
    session,
  );
  assert(r);
  const p: Plan = JSON.parse(String(r.plan)),
    { port } = verify(db, p, String(r.signature)),
    policy = JSON.parse(String(r.policy));
  const scope = hash(String(r.plan));
  assert(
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
    scope,
    grant: String(r.grant_id),
    effort: String(r.effort),
    candidate: p.base,
    input: { question, port },
  };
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
    g = nativeGrant(db, session);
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
  return flash.turn(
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
    effort = p.variant === "default" ? "medium" : p.variant;
  assert(effort === "low" || effort === "medium" || effort === "high");
  const { port, secret } = verify(db, p, signature);
  const wasEnabled = f.enabled;
  db.tx(() => {
    assert(
      f.ready &&
        !f.fault &&
        !db.one(
          "SELECT 1 FROM development WHERE state IN ('queued','running')",
        ) &&
        !db.one(
          "SELECT 1 FROM native_plan JOIN tasks USING(task) WHERE state='open'",
        ),
    );
    assert(
      !db.one(
        "SELECT 1 FROM native_plan WHERE json_extract(plan,'$.session')=? AND json_extract(plan,'$.message')=?",
        p.session,
        p.message,
      ),
    );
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
    db.run("UPDATE switch SET enabled=1");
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
  let outcome = "blocked";
  try {
    const reports = await Promise.all(
      p.questions.map(async (question, i) => {
        const slot = "explore-" + i,
          session = uid("ses"),
          grant = hash(JSON.stringify([scope, session, question]));
        db.run(
          "INSERT INTO workers VALUES(?,?,?,'flash',?,?,2,?,?, 'ready')",
          task,
          slot,
          session,
          JSON.stringify(model("flash")),
          "native:" + scope,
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
                input: { question, port },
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
    assert(spend.active(task));
    outcome = "investigated";
    const result = JSON.stringify({ task, reports });
    return { result, signature: mac(secret, signature + result) };
  } finally {
    spend.cancel(task);
    f.stop(task, outcome);
    spend.stop("paused");
    if (!wasEnabled) f.pause();
  }
}
export function nativeServer(f: Fleet, spend: Spend) {
  schema(f.db);
  for (const r of f.db.all(
    "SELECT task FROM native_plan JOIN tasks USING(task) WHERE state='open'",
  )) {
    spend.cancel(String(r.task));
    f.stop(String(r.task), "interrupted");
  }
  return createServer(async (req, res) => {
    const stop = new AbortController();
    res.once("close", () => stop.abort());
    try {
      assert(
        req.method === "POST" &&
          req.url === "/investigate" &&
          req.headers["content-type"] === "application/json",
      );
      const { plan, signature } = await body(req, 8192);
      const result = await investigate(f, spend, plan, signature, stop.signal);
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify(result));
    } catch {
      res.writeHead(409).end("Investigation blocked");
    }
  });
}
