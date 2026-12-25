import assert from "node:assert/strict";
import { Store } from "./control.js";
import { models, type Role } from "./server.js";

export const flashRoute = "https://api.deepseek.com/chat/completions";
export const outputLimit = 4096;
function integer(n: number, max = Number.MAX_SAFE_INTEGER) {
  assert(Number.isSafeInteger(n) && n >= 0 && n <= max, "invalid amount");
  return n;
}
export function upperFen(
  input: number,
  output: number,
  miss: number,
  generated: number,
) {
  const total =
    BigInt(integer(input)) * BigInt(integer(miss)) +
    BigInt(integer(output)) * BigInt(integer(generated));
  return integer(Number((total + 999999n) / 1000000n));
}
export function month(now: number, zone: string) {
  assert(zone);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(integer(now));
  return ["year", "month"]
    .map((k) => parts.find((p) => p.type === k)!.value)
    .join("-");
}
// Provisioned only by a trusted operator after reconciliation. No HTTP setters.
export type Allowance = {
  id: string;
  kind: "managed" | "benchmark";
  scope: string;
  effort: "low" | "medium" | "high";
  start: number;
  end: number;
  calls: number;
  fen: number;
  approval: string;
};
export type Funding = {
  zone: string;
  period: string;
  externalFen: number;
  validUntil: number;
  evidence: string;
  isolated: boolean;
  currency: "CNY";
  miss: number;
  generated: number;
  priceUntil: number;
};
export type Intent = {
  id: string;
  run: string;
  scope: string;
  effort: string;
  role: Role;
  session: string;
  grant: string;
  candidate: string;
  payload: string;
};
export type Route = {
  model: string;
  transport: string;
  method: string;
  entitled: boolean;
  fallback: boolean;
};
export class Spend {
  constructor(
    readonly db: Store,
    private clock = Date.now,
  ) {
    db.db.exec(`
 CREATE TABLE IF NOT EXISTS inference_policy(singleton INTEGER PRIMARY KEY CHECK(singleton=1),state TEXT,zone TEXT,funding TEXT);
 INSERT OR IGNORE INTO inference_policy VALUES(1,'paused',NULL,NULL);
 CREATE TABLE IF NOT EXISTS allowances(id TEXT PRIMARY KEY,policy TEXT,cancelled INTEGER DEFAULT 0);
 CREATE TABLE IF NOT EXISTS liability(id TEXT PRIMARY KEY,run TEXT REFERENCES allowances(id),period TEXT,at INTEGER,intent TEXT,route TEXT,held INTEGER,actual INTEGER,settled TEXT,receipt TEXT,outcome TEXT,usage TEXT);
 `);
  }
  provision(f: Funding) {
    this.db.tx(() => {
      const old = this.db.one("SELECT * FROM inference_policy")!;
      assert(f.zone === "Asia/Singapore");
      assert(old.state === "paused" && (!old.zone || old.zone === f.zone));
      assert(
        f.period === month(this.clock(), f.zone) &&
          f.currency === "CNY" &&
          f.isolated === true &&
          f.evidence.trim(),
      );
      integer(f.externalFen, 10000);
      assert(
        integer(f.validUntil) > this.clock() &&
          integer(f.priceUntil) > this.clock() &&
          integer(f.miss) >= 200 &&
          integer(f.generated) >= 800,
      );
      this.db.run(
        "UPDATE inference_policy SET zone=?,funding=?,state='ready'",
        f.zone,
        JSON.stringify(f),
      );
    });
  }
  approve(a: Allowance) {
    assert(
      a.id &&
        a.approval.trim() &&
        /^[a-f0-9]{64}$/.test(a.scope) &&
        ["managed", "benchmark"].includes(a.kind) &&
        ["low", "medium", "high"].includes(a.effort),
    );
    assert(integer(a.start) < integer(a.end) && integer(a.calls, 1000) > 0);
    integer(a.fen, 9999);
    this.db.run(
      "INSERT INTO allowances(id,policy) VALUES(?,?)",
      a.id,
      JSON.stringify(a),
    );
  }
  stop(mode: "paused" | "disabled") {
    this.db.run(
      "UPDATE inference_policy SET state=? WHERE state!='disabled'",
      mode,
    );
  }
  cancel(run: string) {
    this.db.run("UPDATE allowances SET cancelled=1 WHERE id=?", run);
  }
  // Read the same conservative exposure used at dispatch. Unknown external
  // consumption must never be shown as spendable headroom.
  status(now = this.clock()) {
    const period = month(now, "Asia/Singapore");
    const policy = this.db.one("SELECT state,funding FROM inference_policy")!;
    const funding: Funding | null = policy.funding
      ? JSON.parse(String(policy.funding))
      : null;
    const row = this.db.one(
      `SELECT
      coalesce(sum(actual),0) actual,
      coalesce(sum(CASE WHEN actual IS NULL THEN held ELSE 0 END),0) held
      FROM liability WHERE actual IS NULL OR settled=? OR period=?`,
      period,
      period,
    )!;
    const actual = Number(row.actual),
      held = Number(row.held);
    const reconciled =
      funding?.period === period &&
      funding.validUntil > now &&
      funding.isolated === true &&
      funding.currency === "CNY";
    const headroom = reconciled
      ? Math.max(0, 10000 - funding.externalFen - actual - held)
      : null;
    const reason =
      policy.state === "disabled"
        ? "Emergency disable"
        : !reconciled
          ? "Funding unverified"
          : funding.priceUntil <= now
            ? "Pricing expired"
            : policy.state !== "ready"
              ? "Paused"
              : headroom! < this.maximum(funding)
                ? "Insufficient headroom"
                : null;
    return { period, actual, held, headroom, reason };
  }
  active(id: string) {
    const row = this.db.one(
      "SELECT policy FROM allowances WHERE id=? AND cancelled=0",
      id,
    );
    if (!row) return false;
    const a: Allowance = JSON.parse(String(row.policy)),
      now = this.clock();
    const { reason } = this.status(now);
    return (
      a.start <= now &&
      now < a.end &&
      (!reason || reason === "Insufficient headroom")
    );
  }
  totals(run: string) {
    const r = this.db.one(
      "SELECT count(*) calls,coalesce(sum(actual),0) actual,coalesce(sum(CASE WHEN actual IS NULL THEN held ELSE 0 END),0) held FROM liability WHERE run=?",
      run,
    )!;
    return {
      calls: Number(r.calls),
      actual: Number(r.actual),
      held: Number(r.held),
    };
  }
  protected maximum(f: Funding) {
    return upperFen(1048576, outputLimit, f.miss, f.generated);
  }
  // The single sender invokes send synchronously after durable commit, before yielding.
  dispatch<T>(
    i: Intent,
    route: Route,
    send: (remainingMs: number) => Promise<T>,
  ) {
    const deadline = this.db.tx(() => {
      const now = this.clock();
      const policy = this.db.one(
        "SELECT funding FROM inference_policy WHERE state='ready'",
      );
      const row = this.db.one(
        "SELECT policy FROM allowances WHERE id=? AND cancelled=0",
        i.run,
      );
      assert(policy && row, "paused or unapproved");
      const f: Funding = JSON.parse(String(policy.funding)),
        a: Allowance = JSON.parse(String(row.policy));
      assert(
        a.scope === i.scope &&
          a.effort === i.effort &&
          i.id &&
          i.session &&
          i.grant &&
          i.candidate &&
          /^[a-f0-9]{64}$/.test(i.payload),
      );
      assert(
        now >= a.start &&
          now < a.end &&
          now < f.validUntil &&
          now < f.priceUntil &&
          month(now, f.zone) === f.period,
        "stale authority",
      );
      const paid = ["developer", "tester", "reviewer", "flash"].includes(
        i.role,
      );
      assert(
        paid || i.role === "astra" || i.role === "sol",
        "unapproved helper",
      );
      assert.deepEqual(
        route,
        paid
          ? {
              model: models.flash,
              transport: flashRoute,
              method: "key",
              entitled: true,
              fallback: false,
            }
          : {
              model: i.role === "astra" ? models.astra : models.sol,
              transport: "opencode-chatgpt",
              method: "oauth",
              entitled: true,
              fallback: false,
            },
      );
      // A connection label supplied by an adapter cannot prove the native
      // OpenCode wire route. Keep subscription dispatch sealed until it can.
      assert(paid, "native subscription transport not attested");
      // Reserve full context at cache-miss peak. No tokenizer estimate or cache discount.
      const held = integer(this.maximum(f));
      const r = this.totals(i.run);
      const { headroom } = this.status(now);
      assert(
        r.calls < a.calls &&
          r.actual + r.held + held <= a.fen &&
          headroom !== null &&
          held <= headroom,
        "limit",
      );
      this.db.run(
        "INSERT INTO liability VALUES(?,?,?,?,?,?,?,NULL,NULL,NULL,'uncertain',NULL)",
        i.id,
        i.run,
        f.period,
        now,
        JSON.stringify(i),
        JSON.stringify(route),
        held,
      );
      return Math.min(a.end, f.validUntil, f.priceUntil);
    });
    const remaining = deadline - this.clock();
    assert(remaining > 0);
    return send(remaining);
  }
  observe(
    id: string,
    usage: { input: number; output: number; providerID: string },
  ) {
    integer(usage.input);
    integer(usage.output);
    assert(usage.providerID);
    const encoded = JSON.stringify(usage);
    assert(
      this.db.run(
        "UPDATE liability SET usage=?,outcome=CASE WHEN actual IS NULL THEN 'answered' ELSE outcome END WHERE id=? AND (usage IS NULL OR usage=?)",
        encoded,
        id,
        encoded,
      ).changes,
    );
  }
  // Only explicit authoritative settlement. A timeout, cancellation or token count never releases money.
  settle(id: string, fen: number, receipt: string) {
    integer(fen);
    assert(receipt.trim());
    const breach = this.db.tx(() => {
      const r = this.db.one("SELECT * FROM liability WHERE id=?", id);
      assert(r);
      if (r.actual !== null) {
        if (r.actual === fen && r.receipt === receipt) return false;
        this.stop("disabled");
        return true;
      }
      const zone = String(
        this.db.one("SELECT zone FROM inference_policy")!.zone,
      );
      const invalid =
        fen > Number(r.held) ||
        !!this.db.one("SELECT 1 FROM liability WHERE receipt=?", receipt);
      if (invalid) this.stop("disabled");
      if (!invalid || fen > Number(r.held))
        this.db.run(
          "UPDATE liability SET actual=?,settled=?,receipt=?,outcome='settled' WHERE id=?",
          fen,
          month(this.clock(), zone),
          receipt,
          id,
        );
      return invalid;
    });
    assert(!breach, "settlement conflict, disabled");
  }
}
