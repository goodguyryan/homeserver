import test from "node:test";
import assert from "node:assert/strict";
import {
  guardRPC,
  inspectWire,
  subscriptionBase,
  type Ticket,
} from "./nativeGuard.js";
import { home, model, startServer } from "./server.js";
import { guardStatus } from "./bridge.js";
import { hash } from "./project.js";
import { uid } from "./control.js";
import { verifyPortBrief } from "./engineering.js";
import { mediated } from "./inference.js";
import type { Runner, Worker } from "./runner.js";

test("read-only Sol brief rejects swapped ports, stale citations and raw deferred reports", () => {
  const refs = [hash("guide"), hash("settings")];
  const brief = {
    summary: "mismatch",
    disagreement: { documented: 8142, configured: 9073 },
    citations: refs,
  };
  verifyPortBrief(brief, refs);
  for (const patch of [
    { summary: "match" },
    { summary: "raw private report" },
    { disagreement: { documented: 9073, configured: 8142 } },
    { citations: refs.toReversed() },
    { report: "deferred" },
  ])
    assert.throws(() => verifyPortBrief({ ...brief, ...patch }, refs));
});

test("wire inspection rejects paid routes, hidden helpers, overrides and mismatched inputs without sending", async () => {
  const text = 'P2:{"action":"plan"}';
  const ticket: Ticket = {
    id: uid("msg"),
    session: uid("ses"),
    role: "astra",
    effort: "high",
    prompt: hash(text),
    binding: hash("test"),
    expires: Date.now() + 25000,
  };
  const body = {
    model: model("astra").id,
    store: false,
    stream: true,
    reasoning: { effort: "high" },
    input: [{ role: "user", content: [{ type: "input_text", text }] }],
  };
  const url = subscriptionBase + "/responses";
  const request = (
    patch: object = {},
    path = url,
    headers: Record<string, string> = {},
  ) =>
    new Request(path, {
      method: "POST",
      body: JSON.stringify({ ...body, ...patch }),
      headers: {
        "content-type": "application/json",
        authorization: "placeholder",
        ...headers,
      },
    });
  const event = {
    sessionID: ticket.session,
    agent: "astra",
    kind: "primary",
    model: model("astra"),
    request: request(),
  };
  assert.equal(await inspectWire(event, ticket), hash(JSON.stringify(body)));
  for (const patch of [
    { kind: "title" },
    { kind: "generate" },
    { kind: "compaction" },
    { agent: "sol" },
    { sessionID: uid("ses") },
    { model: model("astra", "low") },
    { model: model("sol") },
    { request: request({}, "https://api.openai.com/v1/responses") },
    { request: request({}, url + "?fallback=1") },
    { request: request({}, url, { "x-api-key": "forbidden" }) },
    { request: request({}, url, { "content-encoding": "zstd" }) },
    ...[
      { model: model("sol").id },
      { tools: [{ type: "function" }] },
      { reasoning: { effort: "low" } },
      { input: [] },
      {
        input: [
          {
            role: "user",
            content: [{ type: "input_text", text: text + "extra" }],
          },
        ],
      },
      { store: true },
      { previous_response_id: "prior" },
      { conversation: "other" },
      { background: true },
    ].map((v) => ({ request: request(v) })),
  ])
    await assert.rejects(inspectWire({ ...event, ...patch }, ticket));
  await assert.rejects(
    inspectWire(event, { ...ticket, expires: Date.now() - 1 }),
  );
});

test("worker replies cannot cross sessions, arrive after cancel or fall back to scripted results", async () => {
  let deliveries = 0,
    reads = 0;
  const pods: Runner = {
    start: async () => {},
    status: async () => "ready",
    followUp: async () => {},
    cancel: async () => {},
    cleanup: async () => {},
    result: async () => {
      reads++;
      return { id: "workspace", text: "data" };
    },
  };
  let resolve!: (answer: { id: string; text: string }) => void;
  const delayed = new Promise<{ id: string; text: string }>((done) => {
    resolve = done;
  });
  const runner = mediated(pods, pods, async () => {
    deliveries++;
    return delayed;
  });
  const worker: Worker = {
    id: "one",
    role: "flash",
    scope: "blob:test",
    effort: "low",
  };
  const prompt = 'P2:{"action":"investigate"}';
  await runner.followUp(worker, "turn", prompt);
  await assert.rejects(runner.result({ ...worker, id: "two" }, "turn"));
  await assert.rejects(
    runner.result({ ...worker, scope: "blob:other" }, "turn"),
  );
  const pending = runner.result(worker, "turn");
  await assert.rejects(runner.result(worker, "turn"));
  await assert.rejects(runner.followUp(worker, "turn", prompt));
  await runner.cancel(worker);
  resolve({ id: "late", text: "{}" });
  await assert.rejects(pending, /late result/);
  await assert.rejects(runner.followUp(worker, "other", prompt));
  assert.equal(deliveries, 1);
  assert.equal(reads, 0);
});

test(
  "guarded CLI denies direct prompts and refuses reused or expired tickets",
  { skip: process.env.NODE_ENV === "production" },
  async (t) => {
    const site = await startServer(
      home(),
      () => "ok",
      undefined,
      undefined,
      "loopback",
    );
    t.after(site.close);
    const { api, managed: location } = site;
    assert.equal(await guardStatus(site), "loopback");
    const rpc = api.rpc(guardRPC);
    const session = uid("ses");
    const text = 'P2:{"action":"plan"}';
    await api.session.create({
      location,
      agent: "astra",
      id: session,
      title: "astra",
      model: model("astra", "medium"),
      permissions: [{ action: "*", resource: "*", effect: "deny" }],
    });
    const q = { sessionID: session };
    const wait = () =>
      api.experimental.session.wait(q, { signal: AbortSignal.timeout(15000) });
    const ticket: Ticket = {
      id: uid("msg"),
      session,
      role: "astra",
      effort: "medium",
      prompt: hash(text),
      binding: hash("offline"),
      expires: Date.now() + 25000,
    };
    const submit = (t: Ticket) =>
      rpc.submit(JSON.stringify({ ticket: t, text }), { location });
    await assert.rejects(submit({ ...ticket, expires: Date.now() - 1 }));
    assert.equal(await submit(ticket), ticket.id);
    await wait();
    const receipt = () => rpc.receipt(JSON.stringify(ticket), { location });
    assert.equal(JSON.parse(String(await receipt())).route, "loopback");
    await assert.rejects(receipt());
    await assert.rejects(submit(ticket));
    assert.equal(site.requests.length, 1);
    await api.session.prompt({ ...q, id: uid("msg"), text });
    await wait();
    assert.equal(site.requests.length, 1);
    const history = await api.session.context(q);
    assert(history.some((m) => m.type === "assistant" && m.finish === "error"));
  },
);

test(
  "default plugin seals otherwise valid requests, including a direct session prompt",
  { skip: process.env.NODE_ENV === "production" },
  async (t) => {
    const site = await startServer(
      home(),
      () => "unexpected",
      undefined,
      undefined,
      "sealed",
    );
    t.after(site.close);
    assert.equal(await guardStatus(site), "sealed");
    const { api, managed: location } = site;
    const session = uid("ses");
    const text = 'P2:{"action":"plan"}';
    await api.session.create({
      id: session,
      location,
      agent: "astra",
      title: "astra",
      model: model("astra"),
      permissions: [{ action: "*", resource: "*", effect: "deny" }],
    });
    const ticket: Ticket = {
      id: uid("msg"),
      session,
      role: "astra",
      effort: "high",
      prompt: hash(text),
      binding: hash("scope"),
      expires: Date.now() + 25000,
    };
    await assert.rejects(
      api.rpc(guardRPC).submit(JSON.stringify({ ticket, text }), { location }),
    );
    await api.session.prompt({ sessionID: session, id: uid("msg"), text });
    await api.experimental.session.wait(
      { sessionID: session },
      { signal: AbortSignal.timeout(15000) },
    );
    assert.equal(site.requests.length, 0);
  },
);
