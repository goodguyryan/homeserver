import test from "node:test";
import assert from "node:assert/strict";
import { home, startServer } from "./server.js";
import { Store } from "./control.js";
import { Spend, month, flashRoute } from "./spend.js";
import { FlashSender, inspectConnections } from "./inference.js";

test("installed OpenCode catalogue and connection preflight never accepts the loopback key as ChatGPT", async (t) => {
  const site = await startServer(home(), () => {
    throw Error("unexpected");
  });
  t.after(site.close);
  // Catalogue population is asynchronous even when metadata fetch is disabled.
  let profiles = await inspectConnections(site);
  for (let i = 0; i < 120 && profiles.some((p) => !p.available); i++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    profiles = await inspectConnections(site);
  }
  assert.equal(site.requests.length, 0);
  assert(profiles.every((p) => p.method !== "oauth"));
  assert.equal(profiles.length, 3);
  assert(profiles.every((p) => p.available));
  assert(profiles.every((p) => !p.routeMatches && !p.attested));
});
test("subscription metadata fails closed on transport or model overrides, even a clean match cannot attest a send", async () => {
  const settings: Record<string, string> = {
    transport: "http",
    baseURL: "https://chatgpt.com/backend-api/codex",
  };
  const variant = { id: "medium", settings: {} as Record<string, string> };
  const credential = { type: "credential", method: "oauth" };
  const modelSettings = { baseURL: settings.baseURL };
  const headers: Record<string, string> = {
    originator: "opencode",
    "chatgpt-account-id": "private",
    "x-codex-beta-features": "private",
  };
  const api = {
    server: { info: async () => ({ version: "2.6.1" }) },
    provider: { list: async () => ({ data: [{ id: "openai", settings }] }) },
    integration: {
      list: async () => ({
        data: [{ id: "openai", connections: [credential] }],
      }),
    },
    model: {
      list: async () => ({
        data: ["gpt-6.3-astra", "gpt-6.2-sol"].map((id) => ({
          id,
          modelID: id,
          providerID: "openai",
          enabled: true,
          settings: modelSettings,
          headers,
          cost: [],
          variants: [variant],
        })),
      }),
    },
  };
  const inspect = () =>
    inspectConnections(
      { api, managed: { directory: "unused" } } as unknown as Parameters<
        typeof inspectConnections
      >[0],
      "medium",
    );
  const good = await inspect();
  assert(
    good[0].routeMatches &&
      good[1].routeMatches &&
      good.every((p) => !p.attested),
  );
  assert(!JSON.stringify(good).includes("private"));
  modelSettings.baseURL = "https://api.openai.com/v1";
  assert((await inspect()).every((p) => !p.routeMatches));
  modelSettings.baseURL = settings.baseURL;
  headers.Authorization = "forbidden";
  assert((await inspect()).every((p) => !p.routeMatches));
  delete headers.Authorization;
  variant.settings.baseURL = "https://example.invalid";
  assert(!(await inspect())[0].routeMatches);
  delete variant.settings.baseURL;
  settings.transport = "websocket";
  assert((await inspect()).every((p) => !p.routeMatches));
  settings.transport = "http";
  credential.method = "key";
  assert((await inspect()).every((p) => !p.routeMatches));
  credential.method = "oauth";
  settings.apiKey = "sentinel";
  const report = await inspect();
  assert(
    report.every((p) => !p.routeMatches) &&
      !JSON.stringify(report).includes("sentinel"),
  );
});
test("Flash sends once through the gate, retains holds after refusal, records usage separately", async (t) => {
  const now = Date.now(),
    db = new Store(":memory:"),
    s = new Spend(db, () => now);
  t.after(() => db.db.close());
  let calls = 0;
  const sender = new FlashSender(
    s,
    () => "fake",
    async (url, init) => {
      calls++;
      assert.equal(url, flashRoute);
      assert.equal(init?.redirect, "error");
      const body = JSON.parse(String(init?.body));
      assert.equal(body.max_tokens, 4096);
      assert(!body.stream);
      if (calls === 1) return new Response(null, { status: 403 });
      return Response.json({
        model: "deepseek-flash",
        id: "test",
        usage: { prompt_tokens: 12, completion_tokens: 5 },
        choices: [
          {
            finish_reason: "stop",
            message: { role: "assistant", content: "{}" },
          },
        ],
      });
    },
  );
  const req = {
    id: "one",
    run: "run",
    scope: "a".repeat(64),
    role: "flash" as const,
    session: "session",
    effort: "medium",
    grant: "grant",
    candidate: "base",
  };
  await assert.rejects(sender.turn(req, "test"));
  assert.equal(calls, 0);
  s.provision({
    zone: "Asia/Singapore",
    period: month(now, "Asia/Singapore"),
    validUntil: now + 60000,
    evidence: "offline",
    isolated: true,
    currency: "CNY",
    miss: 200,
    generated: 800,
    priceUntil: now + 60000,
  });
  s.approve({
    id: "run",
    kind: "managed",
    scope: req.scope,
    effort: "medium",
    start: now,
    end: now + 60000,
    calls: 2,
    fen: 426,
    approval: "offline",
  });
  await assert.rejects(sender.turn(req, "test"), /Flash completion HTTP 403/);
  await assert.rejects(sender.turn(req, "test"));
  await sender.turn({ ...req, id: "two" }, "test");
  assert.equal(calls, 2);
  assert.deepEqual(s.totals("run"), { calls: 2, actual: 0, held: 426 });
});
