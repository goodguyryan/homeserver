import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID, randomInt } from "node:crypto";
import { once } from "node:events";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { home, startServer, model } from "../managed/dist/server.js";
import { Session } from "../managed/dist/contract.js";
import { Fleet } from "../managed/dist/fleet.js";
import { Hosted } from "../managed/dist/hosted.js";
import { template } from "../managed/dist/kube.js";
import { Sender } from "../managed/dist/relay.js";
import {
  enableWorkspace,
  nativeServer,
} from "../managed/dist/investigation.js";
import { routes } from "./protocol.mjs";
import { workspaceProfile } from "./profile.mjs";
import {
  assignment,
  reportLimit,
  feedbackPacket,
  checkFeedback,
} from "./plugin.mjs";
import { intent, indexReports, checkBrief } from "./workspace.mjs";
test("Sol can cite only observed evidence in the current packet and must cover each report", () => {
  const reports = ["example/stop.js:1", "lib/defaults.js:1"].map((c) => ({
    report: { finding: "see example/stop.js:32", citations: [c] },
  }));
  const tree = {
    files: {
      "example/stop.js": "stop()",
      "lib/defaults.js": "const delay = 100",
    },
  };
  assert.equal(
    indexReports(reports, tree)[1].evidence[0].code,
    tree.files["lib/defaults.js"],
  );
  const data = {
    brief: "A delay",
    citations: ["R1.1", "R2.1"],
    disagreements: "none",
  };
  assert.deepEqual(checkBrief(reports, data).citations, [
    "example/stop.js:1",
    "lib/defaults.js:1",
  ]);
  for (const citations of [
    ["R1.1"],
    [...data.citations, "example/stop.js:32"],
    [...data.citations, "R2.2"],
  ])
    assert.throws(() => checkBrief(reports, { ...data, citations }));
  assert.throws(() =>
    checkBrief(reports, { ...data, brief: "example/stop.js:32" }),
  );
});

test("Sol feedback must cite both checked verdicts without substituting hashes or stale references", () => {
  for (const roles of [
    ["tester", "reviewer"],
    ["reviewer", "tester"],
  ]) {
    const reports = roles.map((role, i) => ({
      role,
      uid: randomUUID(),
      verdict: {
        evidence: [String(i).repeat(64)],
        outcome: i ? "fail" : "pass",
      },
    }));
    const { citationsRequired, reports: indexed } = feedbackPacket(reports);
    assert.deepEqual(citationsRequired, ["R1.1", "R2.1"]);
    assert.deepEqual(
      indexed.map((r) => r.evidence[0].id),
      citationsRequired,
    );
    assert.deepEqual(
      indexed.map((r) => r.evidence[0].raw),
      reports,
    );
    const data = {
      brief: "One check failed.",
      disagreements: "One blocker remains.",
      citations: ["R2.1", "R1.1"],
    };
    assert.deepEqual(
      checkFeedback({ ...data, extra: "ignore" }, citationsRequired),
      data,
    );
    for (const citations of [
      ["R1", "R2"],
      ["R1.1"],
      ["R1.1", "R1.1"],
      ["R1.1", "R2.2"],
      [...citationsRequired, "R3.1"],
      reports.map((r) => r.verdict.evidence[0]),
      reports.map((r) => r.uid),
      null,
    ])
      assert.throws(() =>
        checkFeedback({ ...data, citations }, citationsRequired),
      );
    assert.throws(() =>
      checkFeedback({ ...data, disagreements: "" }, citationsRequired),
    );
    assert.throws(() => feedbackPacket([reports[0], reports[0]]));
  }
});

test("the offline adapter rejects nested, split-identity and unfinished calls before display", async () => {
  assert(!routes().has("deepseek"));
  assert.throws(() => routes({ url: "https://example.org", chat: true }));
  const { adapter } = routes({
    url: "http://127.0.0.1:4199/subscription/v1/responses",
    chat: true,
  }).get("deepseek");
  const frame = (delta, finish_reason = null) =>
    "data: " +
    JSON.stringify({ id: "r", choices: [{ index: 0, delta, finish_reason }] }) +
    "\n\n";
  const input = { questions: ["First question?", "Second question?"] };
  const args = JSON.stringify(input);
  const call = (name, extra = {}, finish = "tool_calls") =>
    new Response(
      frame({ content: "UNVERIFIED" }) +
        frame({
          tool_calls: [
            {
              id: "c",
              index: 0,
              type: "function",
              function: { name, arguments: args.slice(0, 6) },
            },
          ],
        }) +
        frame({
          tool_calls: [
            { index: 0, function: { arguments: args.slice(6) }, ...extra },
          ],
        }) +
        frame({}, finish),
    );
  const parse = (x) => JSON.parse(x).questions;
  for (const bad of [
    call("subagent"),
    call("investigate", { id: "different" }),
    call("investigate", { index: 1 }),
    call("investigate", {}, "length"),
  ])
    await assert.rejects(adapter.plan(bad, parse));
  const ready = await adapter.plan(call("investigate"), parse);
  assert.deepEqual(JSON.parse(ready.call.arguments), input);
  assert.doesNotMatch(await ready.stream.text(), /UNVERIFIED/);
  await assert.rejects(adapter.answer(call("investigate", {}, "stop")));
});

test("bound report instructions fit the signed wire budget without dropping the question", () => {
  const question = "a".repeat(400 - reportLimit.length);
  assert.equal(assignment(question), question + reportLimit);
  assert.throws(() => assignment(question + "b"));
  assert.match(reportLimit, /900 characters.*1-5 exact path:line/);
});
test("mixed requests require fresh evidence and a follow-up needs a scoped brief", () => {
  const prior = { brief: "Workers use the annual tariff." };
  assert.equal(
    intent("Thanks a lot! Now inspect the fallback path.", prior),
    "plan",
  );
  assert.equal(
    intent("How would you explain the tariff in plain English?", prior),
    "followup",
  );
  assert.equal(
    intent("How would you explain the tariff in plain English?", undefined),
    "plan",
  );
  assert.equal(intent("What changed in the latest commit?", prior), "plan");
  assert.equal(
    intent("What can you do to explain caching?", undefined),
    "plan",
  );
  assert.equal(intent("How’s it going?", prior), "chat");
  assert.equal(intent("How do I use a different rate?", prior), "plan");
  assert.equal(intent("Thanks, that makes sense", prior), "chat");
  assert.equal(intent("How does it handle repeated failures?", prior), "plan");
  assert.equal(intent("Explain that and check another file", prior), "plan");
});
test("only explicit change requests qualify for the loopback rehearsal", () => {
  assert.equal(intent("Please implement runtime import counting"), "refuse");
  const classify = (text) =>
    intent(text, { brief: "Import counts exclude types." }, true);
  assert.equal(classify("Please implement runtime import counting"), "develop");
  assert.equal(classify("Could you fix the import count?"), "develop");
  assert.equal(classify("Fix it."), "clarify");
  assert.equal(classify("How would you change this file?"), "plan");
  assert.equal(classify("Explain that in plain English"), "followup");
  assert.equal(classify("Edit the file yourself"), "refuse");
  assert.equal(classify("Fix the count and push it"), "refuse");
});

test("native app and real Fleet ledger on an untouched Git checkout", async (t) => {
  const state = home(),
    root = join(state, "investigations"),
    config = join(root, ".opencode"),
    directory = join(root, "Tickets"),
    location = { directory };
  const log = join(state, "audit");
  mkdirSync(join(config, "plugins"), { recursive: true });
  mkdirSync(join(directory, "lib"), { recursive: true });
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        ...args,
      ],
      { cwd: directory, encoding: "utf8" },
    ).trim();
  git("init", "-q");
  const commit = () => {
    const n = randomInt(1200, 9000);
    if (
      existsSync(join(directory, "index.js")) &&
      readFileSync(join(directory, "lib", "cost.js"), "utf8").includes(
        String(n),
      )
    )
      return commit();
    writeFileSync(
      join(directory, "index.js"),
      "import {fee} from './lib/tariff.js';\nconsole.log(fee(3));",
    );
    writeFileSync(
      join(directory, "lib", "tariff.js"),
      "import {rate} from './cost.js';\nexport const fee=n=>n*rate;",
    );
    writeFileSync(
      join(directory, "lib", "cost.js"),
      "export const rate=" + n + ";",
    );
    git("add", ".");
    git("commit", "-qm", "rates");
    return n;
  };
  let value = commit();
  const image =
      "ghcr.io/goodguyryan/homeserver-opencode@sha256:" + "b".repeat(64),
    pods = new Map(),
    workers = new Map();
  const fleet = new Fleet(
    join(state, "db"),
    {
      async list() {
        return [...pods.values()];
      },
      async create(l) {
        const p = template(l, image),
          uid = randomUUID();
        p.metadata.uid = uid;
        p.status = { phase: "Running", podIP: "127.0.0.1" };
        pods.set(l.name, p);
        workers.set(uid, new Session(home(), uid, l.generation, l.role));
      },
      async remove(l) {
        pods.delete(l.name);
      },
      async deliver(p, a) {
        return workers.get(p.metadata.uid).run(a);
      },
    },
    image,
  );
  const app = new Hosted(state, fleet),
    spend = app.desk.spend;
  fleet.db.run("UPDATE switch SET enabled=1");
  const grant = enableWorkspace(fleet.db, ["openai", "deepseek"]);
  let flash = 0,
    hold;
  const sender = new Sender(
    spend,
    () => assert.fail(),
    {},
    {
      async turn(b, raw) {
        flash++;
        if (hold) {
          hold.started();
          await hold.release;
        }
        const p = JSON.parse(raw);
        assert(p.question.endsWith(reportLimit));
        if (!p.context)
          return {
            id: randomUUID(),
            text: JSON.stringify({ search: ["index.js"] }),
          };
        const line = p.context.find((l) => l.startsWith("lib/cost.js:1 "));
        assert(line.includes(String(value)));
        return {
          id: randomUUID(),
          text: JSON.stringify({
            finding: "RAW " + line,
            citations: ["lib/cost.js:1"],
          }),
        };
      },
    },
  );
  const server = nativeServer(
    fleet,
    spend,
    !process.env.OPENCODE_TEST_BINARY,
  ).listen(0, "127.0.0.1");
  await once(server, "listening");
  let running = true;
  const ticks = (async () => {
    while (running) {
      await app.tick();
      await sender.next();
      await wait(20);
    }
  })();
  t.after(async () => {
    running = false;
    await ticks;
    server.close();
    fleet.ledger.close();
    if (process.env.DEBUG_WORKSPACE && existsSync(log))
      console.log(readFileSync(log, "utf8").slice(-3400));
  });
  let delayed,
    third = false;
  const site = await startServer(state, async (b) => {
    const raw = JSON.stringify(b);
    if (raw.includes("absence control")) return "UNVERIFIED";
    const template = b.input
      ?.at(-1)
      ?.content?.[0]?.text?.match?.(/<template>([\s\S]+?)<\/template>/);
    if (template) {
      assert(!b.tools?.length);
      return template[1]
        .trim()
        .split("\n")
        .filter((l) => l.startsWith("#"))
        .map((l) => l + "\n- (none)")
        .join("\n\n");
    }
    if (b.tools?.some((t) => t.name === "question")) {
      assert.equal(b.tools.length, 1);
      return "conversation";
    }
    if (b.tools?.length) {
      assert(!raw.includes("RAW "));
      if (flash === 0) assert(!raw.includes("rate " + value));
      return {
        tool: "investigate",
        args: {
          questions: [
            "How is the ticket fee computed?",
            "Which value is used by default?",
            ...(third ? ["Which edge cases should tests cover?"] : []),
          ],
        },
      };
    }
    if (raw.includes("RAW ")) {
      assert.equal(b.model, model("sol").id);
      return JSON.stringify({
        brief: "rate " + value,
        citations: ["R1.1", "R2.1", ...(third ? ["R3.1"] : [])],
        disagreements: "none",
      });
    }
    if (delayed) {
      delayed.started();
      await delayed.hold;
      return "STALE RESULT";
    }
    return raw.includes("rate " + value) ? "Checked " + value : "conversation";
  });
  t.after(() => site.close());
  const url =
    JSON.parse(readFileSync(join(state, "config", "opencode", "opencode.json")))
      .providers.openai.settings.baseURL + "/responses";
  const fixture = {
    development: !!process.env.OPENCODE_TEST_BINARY,
    chat: true,
    url,
    controller: "http://127.0.0.1:" + server.address().port + "/investigate",
  };
  writeFileSync(
    join(config, "opencode.json"),
    JSON.stringify({
      ...workspaceProfile(),
      policies: [
        ...workspaceProfile().policies,
        { action: "provider.use", resource: "deepseek", effect: "allow" },
      ],
      providers: undefined,
    }),
  );
  writeFileSync(
    join(config, "plugins", "workspace.js"),
    "import {appendFileSync} from 'node:fs'; import {workspacePlugin} from " +
      JSON.stringify(new URL("./workspace.mjs", import.meta.url).href) +
      ";export default workspacePlugin(" +
      JSON.stringify({ ...grant, root, state }) +
      ",{..." +
      JSON.stringify(fixture) +
      ",log:s=>appendFileSync(" +
      JSON.stringify(log) +
      ",s+'\\n')});",
  );
  const api = site.api,
    session = await api.session.create({
      location,
      agent: "coordinator",
      model: model("astra", "medium"),
    }),
    q = { sessionID: session.id };
  const prompt = async (text, finish = "stop") => {
    await api.session.prompt({ ...q, text });
    await api.experimental.session.wait(q, {
      signal: AbortSignal.timeout(30000),
    });
    const reply = (await api.session.context(q)).findLast(
      (m) => m.type === "assistant",
    );
    assert.equal(reply.finish, finish, JSON.stringify(reply).slice(-1300));
    return JSON.stringify(reply.error ?? reply.content);
  };
  assert.match(
    await prompt("How is ticket pricing computed?"),
    new RegExp("Checked " + value),
  );
  await api.session.get(q);
  await api.session.compact(q);
  await api.experimental.session.wait(q, {
    signal: AbortSignal.timeout(15000),
  });
  const compacted = await api.session.context(q);
  const summary = compacted.find((m) => m.type === "compaction");
  assert(
    summary && !summary.error,
    JSON.stringify(compacted.map((m) => [m.type, m.error?.message])),
  );

  assert.match(
    await prompt("Can you explain that in simpler terms?"),
    new RegExp("Checked " + value),
  );
  await prompt("Thanks, that makes sense");
  assert.equal(flash, 4);
  await prompt("Trace what gets printed by the entry point.");
  assert.equal(flash, 8);
  const events = () =>
    readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line));
  const briefs = events().filter((e) => e.action === "brief");
  assert(
    site.requests.some((b) => b.tools?.some((t) => t.name === "question")),
  );
  assert.equal(briefs.length, 2);
  assert.equal(briefs[0].sol, briefs[1].sol);
  assert.notEqual(briefs[0].sol, session.id);
  assert.equal(workers.size, 4);
  assert.equal(pods.size, 0);
  assert.match(
    await prompt("Please edit the pricing formula yourself.", "error"),
    /read-only/,
  );
  assert.equal(flash, 8);
  const old = value;
  value = commit();
  assert.notEqual(old, value);
  assert.match(
    await prompt("What is the current fee calculation?"),
    new RegExp("Checked " + value),
  );
  const latest = events()
    .filter((e) => e.action === "brief")
    .at(-1);
  assert.notEqual(latest.sol, briefs[0].sol);
  assert.equal(
    events()
      .filter((e) => e.action === "launch")
      .at(-1).plan.revision,
    git("rev-parse", "HEAD"),
  );
  assert.equal(flash, 12);
  let release, notify;
  const started = new Promise((resolve) => {
    notify = resolve;
  });
  delayed = {
    started: notify,
    hold: new Promise((resolve) => {
      release = resolve;
    }),
  };
  const pending = prompt("Inspect what the entry point returns.", "error");
  try {
    await Promise.race([
      started,
      pending.then(() => assert.fail("expected held final response")),
    ]);
    await api.session.switchModel({
      ...q,
      model: { ...model("sol"), variant: "medium" },
    });
  } finally {
    release();
  }
  const failure = await pending;
  delayed = undefined;
  assert(!failure.includes("STALE RESULT"));
  assert.match(failure, /Selection|Stale/);
  assert.equal(events().filter((e) => e.action === "released").length, 3);
  assert.equal(pods.size, 0);
  assert.equal(git("status", "--porcelain"), "");
  assert(!existsSync(join(directory, ".opencode")));
  await api.session.switchModel({ ...q, model: model("flash") });
  assert.match(
    await prompt("Trace the pricing computation again."),
    new RegExp("Checked " + value),
  );
  assert.equal(flash, 20);
  assert.equal(
    events()
      .filter((e) => e.action === "released")
      .at(-1).model,
    "deepseek/deepseek-flash@default",
  );
  // Interrupt a real native tool while the simulated worker is waiting.
  // The controller must release both leases even if a paid reply arrives late.
  let unblock, waitForWorker;
  const workerStarted = new Promise((resolve) => {
    waitForWorker = resolve;
  });
  hold = {
    started: waitForWorker,
    release: new Promise((resolve) => {
      unblock = resolve;
    }),
  };
  try {
    await api.session.prompt({
      ...q,
      text: "Check the source for rounding behavior.",
    });
    await Promise.race([
      workerStarted,
      wait(12000, null, { ref: false }).then(() =>
        assert.fail("no worker started"),
      ),
    ]);
    const result = await api.session.interrupt(q);
    assert(result.interrupted);
  } finally {
    hold = undefined;
    unblock();
  }
  await api.experimental.session.wait(q, {
    signal: AbortSignal.timeout(15000),
  });
  // Deletion is only acknowledged after the next independent inventory.
  const pendingLease = () =>
    fleet.db.one("SELECT 1 FROM leases WHERE released IS NULL");
  for (let i = 0; i < 150 && pendingLease(); i++) await wait(40);
  assert.equal(pods.size, 0);
  assert.equal(
    fleet.db.one("SELECT count(*) n FROM leases WHERE released IS NULL").n,
    0,
  );
  assert.equal(events().filter((e) => e.action === "released").length, 4);
  if (process.env.OPENCODE_TEST_BINARY) {
    const before = flash;
    const prior = events().findLast((e) => e.action === "launch").plan
      .generation;
    assert(prior);
    const started = Promise.withResolvers(),
      release = Promise.withResolvers();
    hold = { started: started.resolve, release: release.promise };
    const file = join(config, "plugins", "workspace.js");
    const source = readFileSync(file);
    const pending = prompt("Check how the price is computed.", "error");
    try {
      await Promise.race([
        started.promise,
        pending.then(() => assert.fail("no held worker")),
      ]);
      unlinkSync(file);
    } finally {
      hold = undefined;
      release.resolve();
    }
    await pending;
    for (let i = 0; i < 250 && pendingLease(); i++) await wait(40);
    assert.equal(flash, before + 1);
    assert.equal(pods.size, 0);
    assert(!pendingLease());
    assert.equal(events().filter((e) => e.action === "released").length, 4);
    writeFileSync(file, source);
    const { baseUrl, headers } = site.connection;
    assert(
      (
        await fetch(baseUrl + "/api/location/reload", {
          method: "POST",
          headers,
        })
      ).ok,
    );
    assert.match(
      await prompt("Investigate the ticket fee again."),
      new RegExp("Checked " + value),
    );
    const current = events().findLast((e) => e.action === "launch").plan
      .generation;
    assert(current && prior !== current);
    assert.equal(flash, before + 5);
    assert.equal(pods.size, 0);
    const priorCount = site.requests.length;
    assert.match(await prompt("Fix it.", "error"), /Which behavior/);
    assert.equal(site.requests.length, priorCount);
    await api.session.switchModel({ ...q, model: model("sol") });
    third = true;
    const beforeWorkers = workers.size;
    await prompt("Please fix the ticket fee calculation for zero tickets.");
    const exploration = events().findLast((x) => x.action === "route");
    assert(exploration.change);
    assert.equal(
      events().findLast((x) => x.action === "launch").plan.primary,
      "openai/gpt-6.2-sol",
    );
    assert.notEqual(
      events().findLast((x) => x.action === "brief").sol,
      session.id,
    );
    assert.equal(workers.size, beforeWorkers + 3);
    assert.equal(flash, before + 11);
    assert.equal(pods.size, 0);
    assert(!pendingLease());
    assert.equal(git("status", "--porcelain"), "");
    third = false;
  }
  const releases = events().filter((e) => e.action === "released").length;
  // Same profile, absent workspace plugin. Use the native client and scripted
  // provider to demonstrate the gap without making a paid request.
  const bare = join(state, "unloaded"),
    outside = join(bare, "repo");
  mkdirSync(join(bare, ".opencode"), { recursive: true });
  mkdirSync(outside);
  execFileSync("git", ["init", "-q"], { cwd: outside });
  writeFileSync(
    join(bare, ".opencode", "opencode.json"),
    readFileSync(join(config, "opencode.json")),
  );
  const control = await api.session.create({
    location: { directory: outside },
    title: "control",
    agent: "coordinator",
    model: model("astra", "medium"),
  });
  const other = { sessionID: control.id };
  await api.session.prompt({
    ...other,
    text: "Trace the behavior (absence control)",
  });
  await api.experimental.session.wait(other, {
    signal: AbortSignal.timeout(15000),
  });
  const unguarded = (await api.session.context(other)).findLast(
    (m) => m.type === "assistant",
  );
  assert.equal(unguarded.finish, "stop");
  assert.match(JSON.stringify(unguarded.content), /UNVERIFIED/);
  assert.equal(
    events().filter((e) => e.action === "released").length,
    releases,
  );
});
