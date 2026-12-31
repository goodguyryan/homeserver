import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { canary, canaryObjective } from "./candidate.js";
import { Desk } from "./desk.js";
import { scope, attemptLimit, draft, type Request } from "./profiles.js";
import type { Fleet } from "./fleet.js";
import {
  managedTurn,
  RouteFailure,
  mediated,
  type FlashSender,
} from "./inference.js";
import { model } from "./server.js";
import type { Runner, Worker } from "./runner.js";
import type { Spend } from "./spend.js";
import { nativeSend, nativeGrant } from "./investigation.js";
import { sendChange, changeGrant } from "./changeRun.js";

// Only the trusted controller and sender can open the node-local SQLite
// database. The outbox contains references, never URLs, credentials or tools.
export function queue(spend: Spend) {
  spend.db.db.exec(`CREATE TABLE IF NOT EXISTS provider_queue(
  id TEXT PRIMARY KEY,task TEXT NOT NULL,session TEXT NOT NULL,op TEXT NOT NULL,
  state TEXT NOT NULL,reply TEXT,result TEXT,at INTEGER NOT NULL)`);
}

export function permitted(spend: Spend, task: string) {
  const db = spend.db;
  const row = db.one(
    `SELECT d.request,d.scope,t.base,t.digest,t.effort,a.policy FROM development d
 JOIN tasks t ON t.task=d.id JOIN allowances a ON a.id=d.id WHERE d.id=? AND
 d.state='running' AND t.state='open' AND a.cancelled=0
 AND EXISTS(SELECT 1 FROM switch WHERE enabled=1)`,
    task,
  );
  assert(row && spend.active(task), "inactive");
  const request: Request = JSON.parse(String(row.request)),
    a = JSON.parse(String(row.policy)),
    inspection = request.base === canary().base,
    p = inspection ? canary() : draft(db, String(row.scope)).profile;
  if (inspection)
    assert(
      !row.digest &&
        request.criteria === "" &&
        request.objective === canaryObjective &&
        a.calls === 8,
    );
  else {
    const limit = attemptLimit(a.calls);
    assert(
      !db.one("SELECT 1 FROM attempts WHERE task=? AND number>?", task, limit),
    );
  }
  assert(
    request.id === task &&
      request.repo === p.repo &&
      request.base === p.base &&
      row.base === p.base &&
      request.effort === row.effort &&
      row.scope === scope(request, p) &&
      a.kind === "managed" &&
      a.scope === row.scope &&
      a.effort === row.effort &&
      a.id === task,
  );
  const calls = db.one(
    "SELECT COUNT(*) n FROM turns WHERE task=? AND json_extract(substr(prompt,4),'$.action')!='workspace'",
    task,
  )!;
  assert(Number(calls.n) <= a.calls);
  return request;
}

type Answer = Awaited<ReturnType<Runner["result"]>>;
function workerFor(
  spend: Spend,
  task: string,
  id: string,
  starting: boolean,
): Worker {
  const { effort, base } = permitted(spend, task);
  const row = spend.db.one(
    "SELECT * FROM workers WHERE task=? AND id=? AND state=?",
    task,
    id,
    starting ? "starting" : "ready",
  );
  assert(row);
  const role = row.role as Worker["role"];
  assert(
    (role === "astra" ||
      role === "sol" ||
      (!starting &&
        (role === "flash" ||
          (base !== canary().base &&
            ["developer", "tester", "reviewer"].includes(role))))) &&
      row.model === JSON.stringify(model(role, effort)),
  );
  return { id, role, effort, scope: String(row.scope) };
}

export function relay(spend: Spend, task: string, pods: Runner): Runner {
  queue(spend);
  const db = spend.db;
  function put(w: Worker, id: string, text?: string) {
    db.tx(() => {
      assert.deepEqual(workerFor(spend, task, w.id, text === undefined), w);
      if (text !== undefined) managedTurn(spend, w, id, text);
      db.run(
        "INSERT INTO provider_queue VALUES(?,?,?,?,'queued',NULL,NULL,?)",
        id,
        task,
        w.id,
        text === undefined ? "start" : "turn",
        Date.now(),
      );
    });
  }
  async function receive(w: Worker, id: string): Promise<Answer> {
    if (
      w.role === "astra" &&
      db.one("SELECT 1 FROM plan_recovery WHERE task=? AND message=?", task, id)
    ) {
      // A separate read-only operation leaves the original blocked send intact.
      id = "history/" + id;
      db.run(
        "INSERT OR IGNORE INTO provider_queue VALUES(?,?,?,'history','queued',NULL,NULL,?)",
        id,
        task,
        w.id,
        Date.now(),
      );
    }
    for (;;) {
      const row = db.one(
        "SELECT * FROM provider_queue WHERE id=? AND task=? AND session=?",
        id,
        task,
        w.id,
      );
      assert(
        row && Date.now() - Number(row.at) < 45000 && spend.active(task),
        "sender unavailable",
      );
      if (row.state === "done")
        return { id: String(row.reply), text: String(row.result) };
      assert(
        row.state === "queued" || row.state === "sending",
        "provider stopped",
      );
      await wait(60);
    }
  }
  const principals: Runner = {
    start: async (w) => {
      const id = "start/" + w.id;
      put(w, id);
      await receive(w, id);
    },
    status: async (w) => {
      assert(
        db.one(
          "SELECT 1 FROM provider_queue WHERE task=? AND session=? AND op='start' AND state='done'",
          task,
          w.id,
        ),
      );
      return "ready";
    },
    followUp: async (w, id, text) => put(w, id, text),
    result: receive,
    cancel: async () => spend.cancel(task),
    cleanup: async () => spend.cancel(task),
  };
  return mediated(principals, pods, async (w, id, text) => {
    put(w, id, text);
    return receive(w, id);
  });
}

export function managedDesk(fleet: Fleet) {
  const desk: Desk = new Desk(
    fleet,
    [
      {
        profile: canary(),
        runner: (r) => relay(desk.spend, r.id, fleet.runner()),
      },
    ],
    (r) => relay(desk.spend, r.id, fleet.runner()),
  );
  queue(desk.spend);
  return desk;
}

// A claim commits before any SDK operation. Uncertain jobs are never reclaimed.
export class Sender {
  constructor(
    readonly spend: Spend,
    private principals: (task: string) => Runner | Promise<Runner>,
    private flash: Pick<FlashSender, "managed">,
    private explorer?: Pick<FlashSender, "turn">,
  ) {
    queue(spend);
  }
  restart() {
    this.spend.db.tx(() => {
      this.spend.stop("paused");
      this.spend.db.run(
        "UPDATE provider_queue SET state='interrupted' WHERE state IN ('queued','sending')",
      );
      this.spend.db.run(
        "UPDATE allowances SET cancelled=1 WHERE cancelled=0 AND json_extract(policy,'$.kind')='managed'",
      );
    });
  }
  async next() {
    const db = this.spend.db;
    if (!db.one("SELECT 1 FROM provider_queue WHERE state='queued' LIMIT 1"))
      return false;
    const item = db.tx(() => {
      const q = db.one(
        "SELECT * FROM provider_queue WHERE state='queued' ORDER BY rowid LIMIT 1",
      );
      if (q)
        db.run("UPDATE provider_queue SET state='sending' WHERE id=?", q.id);
      return q;
    });
    if (!item) return false;
    const task = String(item.task),
      id = String(item.id),
      session = String(item.session);
    try {
      if (item.op === "search" || item.op === "change") {
        assert(this.explorer && Date.now() - Number(item.at) < 65000);
        const send = item.op === "search" ? nativeSend : sendChange;
        const lookup = item.op === "search" ? nativeGrant : changeGrant;
        const answer = await send(this.spend, this.explorer, task, session, id);
        db.tx(() => {
          assert(
            lookup(db, session).task === task &&
              Buffer.byteLength(answer.text) <= 16384,
          );
          assert(
            db.run(
              "UPDATE provider_queue SET state='done',reply=?,result=? WHERE id=? AND state='sending'",
              answer.id,
              answer.text,
              id,
            ).changes,
          );
        });
        return true;
      }
      assert(Date.now() - Number(item.at) < 30000);
      const start = item.op === "start";
      const w = workerFor(this.spend, task, session, start);
      let answer: Answer;
      if (start) {
        assert(id === "start/" + w.id);
        await (await this.principals(task)).start(w);
        answer = { id: w.id, text: "ready" };
      } else if (item.op === "history") {
        const row = db.one(
          "SELECT message FROM plan_recovery WHERE task=?",
          task,
        );
        assert(row && w.role === "astra" && id === "history/" + row.message);
        answer = await (
          await this.principals(task)
        ).result(w, String(row.message));
      } else {
        assert(item.op === "turn");
        const turn = db.one(
          "SELECT prompt FROM turns WHERE message=? AND task=? AND worker=? AND state='uncertain'",
          id,
          task,
          session,
        );
        assert(turn);
        const prompt = String(turn.prompt);
        managedTurn(this.spend, w, id, prompt);
        if (w.role !== "astra" && w.role !== "sol") {
          answer = await this.flash.managed(w, id, prompt);
        } else {
          const runner = await this.principals(task);
          await runner.followUp(w, id, prompt);
          answer = await runner.result(w, id);
        }
      }
      db.tx(() => {
        assert.deepEqual(workerFor(this.spend, task, session, start), w);
        assert(
          Buffer.byteLength(answer.text) <= 16384 &&
            Date.now() - Number(item.at) < 45000,
        );
        assert(
          db.run(
            "UPDATE provider_queue SET state='done',reply=?,result=? WHERE id=? AND state='sending'",
            answer.id,
            answer.text,
            id,
          ).changes,
        );
      });
    } catch (error) {
      db.tx(() => {
        const role = db.one(
          "SELECT role FROM workers WHERE id=?",
          session,
        )?.role;
        if (
          db.one("SELECT 1 FROM sqlite_master WHERE name='development_errors'")
        )
          db.run(
            "INSERT OR IGNORE INTO development_errors VALUES(?,?)",
            task,
            error instanceof RouteFailure
              ? error.message
              : String(role) +
                  " " +
                  item.op +
                  " failed validation or timed out",
          );
        db.run(
          "UPDATE provider_queue SET state='blocked' WHERE id=? AND state='sending'",
          id,
        );
        this.spend.cancel(task);
        if (!db.one("SELECT 1 FROM inference_policy WHERE state='owner'"))
          this.spend.stop("paused");
      });
    }
    return true;
  }
}
