import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { canary, canaryObjective } from "./candidate.js";
import { scope } from "./desk.js";
import { managedTurn } from "./inference.js";
import { hash } from "./project.js";
import { permitted } from "./relay.js";
import { models } from "./server.js";
import {
  outputLimit,
  upperFen,
  type Funding,
  type Spend,
  type Allowance,
} from "./spend.js";
import type { Ticket } from "./nativeGuard.js";

export function authority(spend: Spend) {
  spend.db.db.exec(`
 CREATE TABLE IF NOT EXISTS provider_approval(
 task TEXT PRIMARY KEY REFERENCES allowances(id),account TEXT NOT NULL,flash TEXT NOT NULL,entitlement TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS native_sends(
 message TEXT PRIMARY KEY REFERENCES turns(message),task TEXT NOT NULL,account TEXT NOT NULL,wire TEXT NOT NULL,at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS native_usage(
 message TEXT PRIMARY KEY REFERENCES native_sends(message),providerID TEXT UNIQUE NOT NULL,tokens TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS flash_inventory(
 at INTEGER NOT NULL,flash TEXT NOT NULL,balance TEXT NOT NULL);`);
}

// Operator-only, fixed GETs. Never called by startup, readiness or the UI.
// A balance snapshot is not a per-request invoice and cannot settle a hold.
export async function inventory(
  spend: Spend,
  key: string,
  transport: typeof fetch = fetch,
) {
  assert(key && !/\s/.test(key));
  const get = async (path: "models" | "user/balance") => {
    const r = await transport("https://api.deepseek.com/" + path, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: { authorization: "Bearer " + key, accept: "application/json" },
    });
    assert(
      r.status === 200 &&
        !r.redirected &&
        r.headers.get("content-type")?.startsWith("application/json"),
    );
    return r.json();
  };
  const available = await get("models");
  assert(
    Array.isArray(available.data) &&
      available.data.filter((m: { id: string }) => m.id === "deepseek-flash")
        .length === 1,
  );
  const balance = await get("user/balance");
  assert(
    balance.is_available === true &&
      Array.isArray(balance.balance_infos) &&
      balance.balance_infos.length === 1,
  );
  const { currency, total_balance: value } = balance.balance_infos[0];
  assert(
    currency === "CNY" &&
      typeof value === "string" &&
      /^\d{1,15}(?:\.\d{1,12})?$/.test(value) &&
      /[1-9]/.test(value),
  );
  const at = Date.now();
  spend.db.run(
    "INSERT INTO flash_inventory VALUES(?,?,?)",
    at,
    hash(key),
    value,
  );
  return { at, model: models.flash, currency, available: true };
}

type Approval = {
  scope: string;
  effort: Allowance["effort"];
  calls: number;
  fen: number | null;
  start: number;
  end: number;
  approval: string;
  entitlement: string;
  funding: Funding;
  providers: string[];
  account: string;
  flash: string;
};
export function proposal(effort: string) {
  assert(["low", "medium", "high"].includes(effort));
  const p = canary();
  const request = {
    id: "",
    repo: p.repo,
    base: p.base,
    objective: canaryObjective,
    criteria: "",
    effort,
  };
  return {
    scope: scope(request, p),
    effort,
    providers: [models.astra, models.sol, models.flash],
    calls: 8,
  };
}
// Operator-only provisioning. Bind both connections and the owner-reviewed
// scope atomically to a fresh run. Never accept funding from a web request.
export function approveCanary(
  spend: Spend,
  record: Approval,
  account: string,
  key: string,
) {
  const plan = proposal(record.effort),
    db = spend.db;
  const { start, end, fen, funding, approval, entitlement } = record;
  assert.deepEqual(record.providers, plan.providers);
  assert(
    record.scope === plan.scope &&
      record.calls === 8 &&
      record.account === account &&
      record.flash === hash(key),
  );
  assert(
    /^[a-f0-9]{64}$/.test(account) &&
      key &&
      !/\s/.test(key) &&
      entitlement.trim() &&
      end > Date.now() &&
      end <= Math.min(funding.priceUntil, funding.validUntil),
  );
  const maximum =
    2 * upperFen(1048576, outputLimit, funding.miss, funding.generated);
  assert(fen === null || fen >= maximum, "insufficient run allowance");
  const id = randomUUID();
  spend.provision(funding, () => {
    assert(!db.one("SELECT 1 FROM liability WHERE actual IS NULL"));
    assert(
      !db.one(
        "SELECT 1 FROM allowances WHERE cancelled=0 AND json_extract(policy,'$.end')>?",
        Date.now(),
      ),
    );
    assert(
      !db.one(
        "SELECT 1 FROM development WHERE scope=? OR state IN ('queued','running')",
        plan.scope,
      ),
    );
    spend.approve({
      id,
      kind: "managed",
      scope: plan.scope,
      effort: record.effort,
      calls: 8,
      fen,
      start,
      end,
      approval,
    });
    db.run(
      "INSERT INTO provider_approval VALUES(?,?,?,?)",
      id,
      account,
      hash(key),
      entitlement,
    );
  });
  return { id, maximum };
}

export function connection(spend: Spend, task: string, key: string) {
  permitted(spend, task);
  const row = spend.db.one(
    "SELECT account,flash FROM provider_approval WHERE task=?",
    task,
  );
  assert(row && key && row.flash === hash(key));
  return String(row.account);
}

// Called only inside the dedicated pod, after OpenCode has built the final
// native HTTP request. The plugin never supplies a URL or an API credential.
export function releaseNative(
  spend: Spend,
  ticket: Ticket,
  wire: string,
  account: string,
) {
  const db = spend.db;
  db.tx(() => {
    const row = db.one(
      `SELECT c.task,c.ticket,x.prompt,w.scope,p.account FROM canary_wire c
 JOIN turns x ON x.message=c.message AND x.task=c.task
 JOIN provider_queue q ON q.id=c.message AND q.task=c.task AND q.session=x.worker
 JOIN workers w ON w.id=x.worker AND w.task=c.task
 JOIN provider_approval p ON p.task=c.task
 WHERE c.message=? AND c.route='subscription' AND c.reply IS NULL AND q.state='sending' AND w.id=?`,
      ticket.id,
      ticket.session,
    );
    assert(row && row.account === account && /^[a-f0-9]{64}$/.test(wire));
    assert.deepEqual(ticket, JSON.parse(String(row.ticket)));
    const task = String(row.task);
    const request = permitted(spend, task);
    assert(
      ticket.effort === request.effort &&
        ticket.prompt === hash(String(row.prompt)),
    );
    const current = managedTurn(
      spend,
      {
        id: ticket.session,
        role: ticket.role,
        scope: String(row.scope),
        effort: ticket.effort,
      },
      ticket.id,
      String(row.prompt),
    );
    assert(
      current.task === task &&
        (ticket.role === "astra" || ticket.role === "sol"),
    );
    assert(
      ticket.binding ===
        hash(
          JSON.stringify([
            task,
            current.approvalScope,
            current.base,
            current.model,
            current.grant_id,
            current.scope,
            current.turnKey,
            [],
          ]),
        ),
    );
    assert(Date.now() < ticket.expires);
    db.run(
      "INSERT INTO native_sends VALUES(?,?,?,?,?)",
      ticket.id,
      task,
      account,
      wire,
      Date.now(),
    );
  });
}

export function callbacks(spend: Spend, secret: string) {
  assert(secret.length >= 32);
  return createServer(
    { requestTimeout: 3000, headersTimeout: 3000 },
    async (req, res) => {
      try {
        assert(
          req.method === "POST" &&
            req.url === "/permit" &&
            req.headers.authorization === "Bearer " + secret,
        );
        const pieces: Buffer[] = [];
        let size = 0;
        for await (const part of req) {
          size += part.length;
          assert(size <= 2048);
          pieces.push(part);
        }
        const { ticket, wire, account } = JSON.parse(
          Buffer.concat(pieces).toString(),
        );
        releaseNative(spend, ticket, wire, account);
        res.writeHead(204).end();
      } catch {
        res.writeHead(403).end();
      }
    },
  );
}
