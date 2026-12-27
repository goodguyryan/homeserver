import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { OpenCode } from "@opencode/client";
import { install } from "./provider.js";
import { usage } from "./evidence.js";
import { guardStatus, subscriptionAccount } from "./bridge.js";
import { env, home } from "./server.js";

test(
  "installed managed server starts without credentials and exposes only a guarded loopback connection",
  { skip: process.env.NODE_ENV === "production" },
  async (t) => {
    const root = home();
    install(root);
    const directory = join(root, "empty");
    const socket = createServer();
    socket.listen(0, "127.0.0.1");
    await once(socket, "listening");
    const address = socket.address();
    assert(address && typeof address === "object");
    socket.close();
    const rpc = readFileSync(join(root, "rpc"), "utf8");
    assert.notEqual(rpc, readFileSync(join(root, "callback"), "utf8"));
    const bin = resolve(
      "node_modules/@opencode/cli-" +
        (process.platform === "win32" ? "windows" : process.platform) +
        "-" +
        process.arch +
        "/bin/opencode" +
        (process.platform === "win32" ? ".exe" : ""),
    );
    const child = spawn(
      bin,
      ["serve", "--hostname", "127.0.0.1", "--port", String(address.port)],
      {
        env: { ...env(root), OPENCODE_PASSWORD: rpc },
        cwd: directory,
        windowsHide: true,
        stdio: "ignore",
      },
    );
    t.after(() => {
      child.kill();
    });
    const baseUrl = "http://127.0.0.1:" + address.port;
    const api = OpenCode.make({
      baseUrl,
      headers: {
        authorization:
          "Basic " + Buffer.from("opencode:" + rpc).toString("base64"),
      },
    });
    for (let n = 0; n < 150; n++) {
      if (await api.server.info().catch(() => null)) break;
      assert.equal(child.exitCode, null);
      await wait(100);
    }
    assert.equal((await fetch(baseUrl + "/api/info")).status, 401);
    const site = { api, managed: { directory } };
    assert.equal(await guardStatus(site), "subscription");
    await assert.rejects(subscriptionAccount(site, "low"));
    const agents = (await api.agent.list({ location: site.managed })).data;
    for (const name of ["astra", "sol"])
      assert(agents.some((x) => x.id === name));
  },
);

import { Store, uid } from "./control.js";
import { Spend, month } from "./spend.js";
import { hash } from "./project.js";
import { canary, canaryObjective } from "./candidate.js";
import {
  authority,
  proposal,
  approveCanary,
  callbacks,
  connection,
} from "./authority.js";
import { Sender } from "./relay.js";
import { nativeGuard, subscriptionBase, type Ticket } from "./nativeGuard.js";
import { model } from "./server.js";
import { CanaryPrincipals } from "./bridge.js";
import type { Endpoint } from "./runner.js";

test("subscription release is local, exact, single use and separate from Flash liability", async (t) => {
  const db = new Store(":memory:"),
    spend = new Spend(db);
  t.after(() => db.db.close());
  authority(spend);
  db.db.exec(
    "CREATE TABLE development(id TEXT PRIMARY KEY,scope TEXT,request TEXT,state TEXT);CREATE TABLE switch(enabled INTEGER);INSERT INTO switch VALUES(1)",
  );
  const sender = new Sender(
    spend,
    () => {
      throw Error("unexpected");
    },
    {
      managed: async () => {
        throw Error("unexpected");
      },
    },
  );
  const now = Date.now(),
    end = now + 60000,
    account = hash("synthetic"),
    key = "offline",
    effort = "low" as const;
  const approval = {
    ...proposal(effort),
    effort,
    fen: 426,
    start: now,
    end,
    approval: "offline",
    entitlement: "test only",
    account,
    flash: hash(key),
    funding: {
      period: month(now, "Asia/Singapore"),
      zone: "Asia/Singapore",
      currency: "CNY" as const,
      evidence: "offline",
      validUntil: end,
      priceUntil: end,
      isolated: true,
      miss: 200,
      generated: 800,
    },
  };
  for (const changes of [
    { calls: 9 },
    { scope: hash("changed") },
    { account: hash("wrong") },
    { fen: 425 },
    { approval: "" },
    { providers: [] },
  ]) {
    assert.throws(() =>
      approveCanary(spend, { ...approval, ...changes }, account, key),
    );
    assert.equal(db.one("SELECT state FROM inference_policy")?.state, "paused");
  }
  const { id: task, maximum } = approveCanary(spend, approval, account, key);
  assert.equal(maximum, 426);
  const p = canary(),
    session = uid("ses"),
    id = uid("msg"),
    text = 'P2:{"action":"plan"}';
  const request = {
    id: task,
    repo: p.repo,
    base: p.base,
    effort,
    objective: canaryObjective,
    criteria: "",
  };
  db.run(
    "INSERT INTO development VALUES(?,?,?,'running')",
    task,
    approval.scope,
    JSON.stringify(request),
  );
  db.run(
    "INSERT INTO tasks VALUES(?,?,?,?,'open',NULL)",
    task,
    p.base,
    "",
    effort,
  );
  const selected = JSON.stringify(model("astra", effort));
  db.run(
    "INSERT INTO workers VALUES(?, 'astra',?,'astra',?,'authority',2,'grant',NULL,'ready')",
    task,
    session,
    selected,
  );
  db.run(
    "INSERT INTO turns VALUES(?,'plan',?,?,?,NULL,NULL,'uncertain')",
    task,
    session,
    id,
    text,
  );
  db.run(
    "INSERT INTO provider_queue VALUES(?,?,?,'turn','sending',NULL,NULL,?)",
    id,
    task,
    session,
    now,
  );
  assert.equal(connection(spend, task, key), account);
  assert.throws(() => connection(spend, task, "changed"));
  new CanaryPrincipals({} as Endpoint, spend, task, account);
  const ticket: Ticket = {
    session,
    id,
    role: "astra",
    effort,
    prompt: hash(text),
    expires: now + 25000,
    binding: hash(
      JSON.stringify([
        task,
        approval.scope,
        p.base,
        selected,
        "grant",
        "authority",
        "plan",
        [],
      ]),
    ),
  };
  db.run(
    "INSERT INTO canary_wire(message,task,ticket,route) VALUES(?,?,?,'subscription')",
    id,
    task,
    JSON.stringify(ticket),
  );
  const secret = hash("local callback");
  const server = callbacks(spend, secret);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const port = addr.port;
  async function send(
    who: string,
    token = secret,
    offer = ticket,
    wire = hash("mock"),
  ) {
    const result = await fetch("http://127.0.0.1:" + port + "/permit", {
      method: "POST",
      headers: { authorization: "Bearer " + token },
      body: JSON.stringify({ ticket: offer, wire, account: who }),
    });
    return result.status;
  }
  assert.equal(await send(account, "wrong"), 403);
  assert.equal(await send(hash("different")), 403);
  assert.equal(
    await send(account, secret, { ...ticket, effort: "medium" }),
    403,
  );
  db.run("UPDATE switch SET enabled=0");
  assert.equal(await send(account), 403);
  db.run("UPDATE switch SET enabled=1");
  const hooks = new Map<string, (e: unknown) => Promise<void>>();
  let submit!: (raw: string) => Promise<string>;
  const guard = nativeGuard(
    undefined,
    async (t, w, a) => (await send(a, secret, t, w)) === 204,
  );
  await guard.setup({
    integration: {
      connection: {
        active: async () => ({
          method: "oauth",
          type: "credential",
          id: "synthetic",
        }),
      },
    },
    session: {
      hook: async (k, fn) => {
        hooks.set(k, fn as (e: unknown) => Promise<void>);
      },
      prompt: async ({ id }) => ({ id }),
    },
    rpc: {
      register: async (_, methods) => {
        submit = methods.submit;
      },
    },
  });
  await submit(JSON.stringify({ ticket, text }));
  const event = {
    sessionID: session,
    kind: "primary",
    agent: "astra",
    model: model("astra", effort),
    request: new Request(subscriptionBase + "/responses", {
      method: "POST",
      headers: {
        authorization: "placeholder",
        originator: "opencode",
        "chatgpt-account-id": "test",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: model("astra").id,
        reasoning: { effort },
        stream: true,
        store: false,
        input: [{ role: "user", content: [{ type: "input_text", text }] }],
      }),
    }),
    response: undefined as Response | undefined,
  };
  // Only the authorization callback runs. Never dispatch the mock Request.
  await hooks.get("http.request")!(event);
  assert.equal(event.response, undefined);
  assert.equal(event.request.redirect, "error");
  assert.equal(await send(account), 403);
  assert.equal(db.one("SELECT count(*) n FROM native_sends")?.n, 1);
  assert.deepEqual(spend.totals(task), { calls: 0, actual: 0, held: 0 });
  const before = usage(db, task);
  assert.equal(before.bound, true);
  assert.equal(before.subscription.length, 1);
  assert.equal(before.subscription[0].model, "openai/gpt-6.3-astra");
  assert.match(
    JSON.stringify(before),
    /"releases":1,"observed":0,"input":null/,
  );
  db.run(
    "INSERT INTO native_usage VALUES(?,?,?)",
    id,
    "private-provider-id",
    JSON.stringify({
      input: 10,
      output: 2,
      reasoning: 0,
      cache: { read: 2, write: 0 },
      extra: "unsafe",
    }),
  );
  const after = usage(db, task);
  assert.deepEqual(after.subscription, [
    {
      model: "openai/gpt-6.3-astra",
      releases: 1,
      observed: 1,
      input: 10,
      output: 2,
      reasoning: 0,
      cacheRead: 2,
      cacheWrite: 0,
    },
  ]);
  for (const sensitive of [
    account,
    id,
    task,
    session,
    "unsafe",
    "private-provider-id",
  ])
    assert(!JSON.stringify(after).includes(sensitive));
  sender.restart();
  assert.equal(await sender.next(), false);
  assert.equal(
    db.one("SELECT state FROM provider_queue")?.state,
    "interrupted",
  );
  assert(!spend.active(task));
  assert.equal(db.one("SELECT count(*) n FROM native_sends")?.n, 1);
});

import { inventory } from "./authority.js";
test("Flash inventory checks the exact account model and CNY without inference, grants or settlement", async (t) => {
  const db = new Store(":memory:"),
    spend = new Spend(db);
  t.after(() => db.db.close());
  authority(spend);
  let selected = "deepseek-flash",
    currency = "CNY",
    amount = "1.000005";
  const paths: string[] = [];
  const get: typeof fetch = async (url, init) => {
    assert.equal(init?.method, "GET");
    assert.equal(init?.redirect, "error");
    assert.equal(
      new Headers(init?.headers).get("authorization"),
      "Bearer fake",
    );
    paths.push(String(url));
    if (url === "https://api.deepseek.com/models")
      return Response.json({ data: [{ id: selected }] });
    assert.equal(url, "https://api.deepseek.com/user/balance");
    return Response.json({
      is_available: true,
      balance_infos: [{ currency, total_balance: amount }],
    });
  };
  const report = await inventory(spend, "fake", get);
  assert(report.available && !JSON.stringify(report).includes(amount));
  assert.equal(paths.length, 2);
  currency = "USD";
  await assert.rejects(inventory(spend, "fake", get));
  currency = "CNY";
  amount = "0.00";
  await assert.rejects(inventory(spend, "fake", get));
  selected = "deepseek-v4-pro";
  await assert.rejects(inventory(spend, "fake", get));
  assert.equal(db.one("SELECT count(*) n FROM flash_inventory")?.n, 1);
  assert.equal(db.one("SELECT state FROM inference_policy")?.state, "paused");
  assert.equal(db.one("SELECT count(*) n FROM liability")?.n, 0);
  assert.equal(db.one("SELECT count(*) n FROM allowances")?.n, 0);
});

import { approveProject, projectPlan } from "./authority.js";
import { register, scope } from "./profiles.js";
import { synthetic } from "./candidate.js";
test("project approval requires a completed same-account inspection, settled Flash usage and the reviewed plan", (t) => {
  const db = new Store(":memory:"),
    spend = new Spend(db);
  t.after(() => db.db.close());
  authority(spend);
  db.db.exec(
    "CREATE TABLE development(id TEXT PRIMARY KEY,scope TEXT,request TEXT,state TEXT)",
  );
  const { profile } = synthetic(home(), "bug");
  register(db, profile);
  assert.throws(() => register(db, { ...profile, check: "other\n" }));
  assert.throws(() => register(db, { ...profile, test: "run.sh" }));
  const effort = "low" as const,
    request = {
      repo: profile.repo,
      base: profile.base,
      id: "draft",
      effort,
      objective: "Validate ports",
      criteria: "Keep overrides",
    };
  const fingerprint = scope(request, profile);
  db.run(
    "INSERT INTO project_drafts VALUES(?,?,?)",
    fingerprint,
    JSON.stringify(request),
    Date.now(),
  );
  const plan = projectPlan(spend, fingerprint, 1);
  assert.equal(plan.calls, 20);
  assert.equal(plan.flashCalls, 6);
  assert.throws(() => projectPlan(spend, fingerprint, 10));
  const now = Date.now(),
    end = now + 60000,
    account = hash("connection"),
    key = "fixture",
    inspection = "synthetic-test";
  const record = {
    ...plan,
    effort,
    plan,
    inspection,
    start: now,
    end,
    account,
    flash: hash(key),
    approval: "test",
    entitlement: "test",
    fen: 1278,
    funding: {
      period: month(now, "Asia/Singapore"),
      zone: "Asia/Singapore",
      currency: "CNY" as const,
      evidence: "test",
      validUntil: end,
      priceUntil: end,
      isolated: true,
      miss: 200,
      generated: 800,
    },
  };
  const approve = () => approveProject(spend, record, account, key);
  assert.throws(approve);
  db.run(
    "INSERT INTO development VALUES(?,?,?,'inspected')",
    inspection,
    "demo",
    "{}",
  );
  db.run(
    "INSERT INTO allowances VALUES(?,?,1)",
    inspection,
    JSON.stringify({ end, kind: "managed" }),
  );
  db.run(
    "INSERT INTO provider_approval VALUES(?,?,?,?)",
    inspection,
    account,
    hash(key),
    "test",
  );
  db.run(
    "INSERT INTO tasks VALUES(?,?,?,?,'inspected',NULL)",
    inspection,
    canary().base,
    "",
    effort,
  );
  db.run(
    "INSERT INTO workers VALUES(?,'astra','session','astra','{}','authority',2,'grant',NULL,'ready')",
    inspection,
  );
  for (let i = 0; i < 6; i++) {
    const id = "turn" + i;
    db.run(
      "INSERT INTO turns VALUES(?,?,'session',?,'{}',?,'{}','done')",
      inspection,
      id,
      id,
      id,
    );
    db.run(
      "INSERT INTO native_sends VALUES(?,?,?,?,?)",
      id,
      inspection,
      account,
      hash(id),
      now,
    );
    db.run("INSERT INTO native_usage VALUES(?,?,?)", id, id, "{}");
  }
  for (const id of ["a", "b"])
    db.run(
      "INSERT INTO liability VALUES(?,?,?,?,'{}','{}',213,NULL,NULL,NULL,'answered','{}')",
      id,
      inspection,
      record.funding.period,
      now,
    );
  assert.throws(approve);
  db.run("UPDATE inference_policy SET zone='Asia/Singapore'");
  spend.settle("a", 1, "test-a");
  spend.settle("b", 1, "test-b");
  assert.throws(() =>
    approveProject(
      spend,
      { ...record, account: hash("other") },
      hash("other"),
      key,
    ),
  );
  assert.throws(() =>
    approveProject(
      spend,
      { ...record, plan: { ...plan, criteria: "different" } },
      account,
      key,
    ),
  );
  assert.throws(() =>
    approveProject(spend, { ...record, fen: 1277 }, account, key),
  );
  const granted = approve();
  assert.equal(granted.maximum, 1278);
  assert(spend.active(granted.id));
  assert.throws(approve);
});
