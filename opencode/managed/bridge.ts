import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { guardRPC, type Ticket } from "./nativeGuard.js";
import { Local, type Worker, type Endpoint } from "./runner.js";
import { model } from "./server.js";
import { managedTurn, inspectConnections, RouteFailure } from "./inference.js";
import type { Spend } from "./spend.js";
import { hash } from "./project.js";
import { canary } from "./candidate.js";

// Only poll the side-effect-free readiness method. Never retry a submission.
export async function guardStatus(site: Endpoint) {
  const rpc = site.api.rpc(guardRPC);
  const options = {
    location: site.managed,
    signal: AbortSignal.timeout(12000),
  };
  await site.api.agent.list({ location: site.managed });
  for (let i = 0; i < 100; i++) {
    try {
      return await rpc.ready("", options);
    } catch (error) {
      if ((error as { type?: string })?.type !== "rpc.unavailable")
        throw Error("guard unavailable");
      await wait(100);
    }
  }
  throw Error("missing native guard");
}

export async function subscriptionAccount(site: Endpoint, effort: string) {
  const roles = (await inspectConnections(site, effort)).slice(0, 2);
  const account = roles[0]?.account;
  assert(
    account &&
      roles.length === 2 &&
      roles.every((r) => r.routeMatches && r.account === account),
    "no matched subscription",
  );
  return account;
}

// A loopback receipt is never a subscription receipt.
export class CanaryPrincipals extends Local {
  constructor(
    site: Endpoint,
    private spend: Spend,
    private task: string,
    private account?: string,
  ) {
    super(site);
    spend.db.db.exec(`CREATE TABLE IF NOT EXISTS canary_wire(
    message TEXT PRIMARY KEY, task TEXT, ticket TEXT, route TEXT,
    wire TEXT, reply TEXT UNIQUE, tokens TEXT)`);
  }
  private get route() {
    return this.account ? "subscription" : "loopback";
  }
  private async verify(w: Worker) {
    assert.equal(await guardStatus(this.site), this.route, "guard not ready");
    if (this.account)
      assert.equal(
        await subscriptionAccount(this.site, w.effort),
        this.account,
      );
  }
  async start(w: Worker) {
    assert(w.role === "astra" || w.role === "sol");
    await this.verify(w);
    const s = await this.api.session.create({
      location: this.site.managed,
      agent: w.role,
      title: w.role,
      id: w.id,
      model: model(w.role, w.effort),
      permissions: [{ action: "*", resource: "*", effect: "deny" }],
    });
    assert.equal(s.id, w.id);
    await this.status(w);
  }
  private binding(row: Record<string, unknown>) {
    return hash(
      JSON.stringify([
        this.task,
        row.approvalScope,
        row.base,
        row.model,
        row.grant_id,
        row.scope,
        row.turnKey,
        ...(row.base === canary().base ? [] : [row.digest]),
        [],
      ]),
    );
  }
  async followUp(w: Worker, id: string, text: string) {
    await this.verify(w);
    await this.status(w);
    assert(w.role === "astra" || w.role === "sol");
    const db = this.spend.db;
    const role = w.role;
    const ticket = db.tx(() => {
      const row = managedTurn(this.spend, w, id, text);
      const p = JSON.parse(text.slice(3));
      assert(row.task === this.task);
      if (row.base !== canary().base) {
        // managedTurn rechecks the full project proposal and durable evidence.
        assert(
          db.one(
            "SELECT 1 FROM project_drafts WHERE scope=?",
            row.approvalScope,
          ),
        );
      } else if (role === "sol") {
        assert(
          row.slot === "sol" &&
            row.scope === "evidence" &&
            row.turnKey === "findings" &&
            p.action === "consolidate",
        );
        const reports = db.all(
          "SELECT result FROM turns WHERE task=? AND key IN ('inspect/explore-0','inspect/explore-1') AND state='done' ORDER BY key",
          this.task,
        );
        assert.equal(reports.length, 2);
        assert.deepEqual(
          p.reports,
          reports.map((x) => JSON.parse(String(x.result))),
        );
        assert.deepEqual(
          p.refs,
          p.reports.map((r: object) => hash(JSON.stringify(r))),
        );
      } else if (row.turnKey === "plan")
        assert(p.action === "plan" && p.base === row.base);
      else {
        assert(
          p.action === "decide" &&
            p.payload.task === this.task &&
            p.payload.base === row.base &&
            [
              "grant/sol",
              "grant/explore-0",
              "grant/explore-1",
              "resolve",
            ].includes(p.payload.key) &&
            row.turnKey === "decision/" + p.payload.key,
        );
        if (p.payload.key === "resolve") {
          const sol = db.one(
            "SELECT result FROM turns WHERE task=? AND key='findings' AND state='done'",
            this.task,
          );
          assert(sol);
          assert.deepEqual(
            p.payload.proposal.brief,
            JSON.parse(String(sol.result)),
          );
        }
      }
      const a = db.one(
        "SELECT json_extract(policy,'$.end') AS deadline, json_extract(policy,'$.scope') AS scope FROM allowances WHERE id=? AND cancelled=0",
        this.task,
      );
      assert(a && a.scope === row.approvalScope);
      const t: Ticket = {
        session: w.id,
        id,
        role,
        effort: w.effort,
        prompt: hash(text),
        expires: Math.min(Number(a.deadline), Date.now() + 25000),
        binding: this.binding(row),
      };
      db.run(
        "INSERT INTO canary_wire(message,task,ticket,route) VALUES(?,?,?,?)",
        id,
        this.task,
        JSON.stringify(t),
        this.route,
      );
      return t;
    });
    assert.equal(
      await this.api.rpc(guardRPC).submit(JSON.stringify({ ticket, text }), {
        location: this.site.managed,
        signal: AbortSignal.timeout(10000),
      }),
      id,
    );
  }
  async result(w: Worker, id: string) {
    const db = this.spend.db;
    const row = db.one(
      "SELECT ticket,prompt,c.route FROM canary_wire c JOIN turns t ON t.message=c.message AND c.task=t.task WHERE c.message=? AND c.task=? AND t.worker=? AND c.reply IS NULL",
      id,
      this.task,
      w.id,
    );
    assert(row && row.route === this.route);
    const ticket: Ticket = JSON.parse(String(row.ticket));
    const q = { sessionID: w.id };
    const recovered =
      this.account &&
      db.one(
        `SELECT n.wire,n.at FROM native_sends n
       JOIN provider_queue h ON h.id='history/'||n.message AND h.task=n.task AND h.session=? AND h.op='history' AND h.state='sending'
       JOIN turns x ON x.message=n.message AND x.task=n.task AND x.key='plan'
       WHERE n.message=? AND n.task=? AND n.account=?`,
        w.id,
        id,
        this.task,
        this.account,
      );
    if (recovered) {
      assert(
        w.role === "astra" &&
          ticket.id === id &&
          ticket.session === w.id &&
          ticket.role === w.role &&
          ticket.effort === w.effort,
      );
      assert(
        ticket.prompt === hash(String(row.prompt)) &&
          Number(recovered.at) < ticket.expires,
      );
      assert(
        db.one(
          "SELECT 1 FROM plan_recovery WHERE task=? AND message=?",
          this.task,
          id,
        ),
      );
      await this.verify(w);
      const current = managedTurn(this.spend, w, id, String(row.prompt));
      assert(
        current.task === this.task && ticket.binding === this.binding(current),
      );
    } else
      await this.api.experimental.session.wait(q, {
        signal: AbortSignal.timeout(20000),
      });
    await this.status(w);
    const history = await this.api.session.context(q);
    const start = history.findIndex((m) => m.type === "user" && m.id === id);
    assert(start >= 0);
    if (recovered) {
      const user = history[start];
      assert(
        user.type === "user" &&
          user.text === row.prompt &&
          history.filter((m) => m.type === "user").length === 1,
      );
    }
    const turn = history.slice(start + 1).filter((m) => m.type !== "idle");
    const msg = turn[0];
    if (
      this.account &&
      (!msg || msg.type !== "assistant" || msg.error || msg.finish !== "stop")
    ) {
      const status = String(
        await this.api
          .rpc(guardRPC)
          .failure(JSON.stringify({ session: w.id, id }), {
            location: this.site.managed,
            signal: AbortSignal.timeout(2500),
          }),
      );
      if (
        /^(HTTP [1-5][0-9]{2}|denied|sent|answered|armed|checking)$/.test(
          status,
        )
      )
        throw new RouteFailure("ChatGPT " + w.role + " failed · " + status);
    }
    assert(
      turn.length === 1 &&
        msg.type === "assistant" &&
        msg.agent === w.role &&
        msg.finish === "stop" &&
        !msg.retry &&
        !msg.error &&
        !msg.content.some((c) => c.type === "tool"),
      "ambiguous native answer",
    );
    assert.deepEqual(msg.model, {
      ...model(w.role, w.effort),
      variant: w.role === "astra" ? w.effort : "default",
    });
    if (this.account)
      assert(msg.credentialID && hash(msg.credentialID) === this.account);
    const output = msg.content.filter((c) => c.type === "text");
    assert(output.length === 1 && Buffer.byteLength(output[0].text) <= 16384);
    // A historical answer uses the original durable release plus matching
    // authenticated session history. Never mint or replay an expired ticket.
    let wire: string;
    if (recovered) wire = String(recovered.wire);
    else {
      const receipt = JSON.parse(
        String(
          await this.api
            .rpc(guardRPC)
            .receipt(JSON.stringify({ session: w.id, id }), {
              location: this.site.managed,
              signal: AbortSignal.timeout(5000),
            })
            .catch(() => {
              throw new RouteFailure(
                "ChatGPT " + w.role + " response guard rejected receipt",
              );
            }),
        ),
      );
      assert.deepEqual(receipt.ticket, ticket);
      assert(receipt.route === this.route);
      wire = receipt.wire;
    }
    assert(/^[a-f0-9]{64}$/.test(wire));
    if (this.account) {
      const providerID = msg.native?.responseId;
      assert(
        typeof providerID === "string" &&
          providerID.length > 0 &&
          providerID.length <= 256,
      );
      assert(
        msg.tokens &&
          [
            msg.tokens.input,
            msg.tokens.output,
            msg.tokens.reasoning,
            msg.tokens.cache.read,
            msg.tokens.cache.write,
          ].every((n) => Number.isSafeInteger(n) && n >= 0),
      );
      // Preserve observed usage even if a cancellation fences the decision.
      assert(
        db.run(
          "INSERT INTO native_usage SELECT message,?,? FROM native_sends WHERE message=? AND wire=? AND account=?",
          providerID,
          JSON.stringify(msg.tokens),
          id,
          wire,
          this.account,
        ).changes,
      );
    }
    db.tx(() => {
      managedTurn(this.spend, w, id, String(row.prompt));
      assert(recovered || ticket.expires > Date.now());
      if (this.account)
        assert(
          db.one(
            "SELECT 1 FROM native_sends WHERE message=? AND wire=? AND account=?",
            id,
            wire,
            this.account,
          ),
        );
      assert(
        db.run(
          "UPDATE canary_wire SET wire=?,reply=?,tokens=? WHERE message=? AND reply IS NULL",
          wire,
          msg.id,
          JSON.stringify(msg.tokens ?? null),
          id,
        ).changes,
      );
    });
    return { id: msg.id, text: output[0].text };
  }
}
