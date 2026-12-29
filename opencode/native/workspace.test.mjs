import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID, randomInt } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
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
import { intent } from "./workspace.mjs";
import { workspaceProfile } from "./profile.mjs";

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
  assert.equal(intent("How do I use a different rate?", prior), "plan");
  assert.equal(intent("Thanks, that makes sense", prior), "chat");
  assert.equal(intent("How does it handle repeated failures?", prior), "plan");
  assert.equal(intent("Explain that and check another file", prior), "plan");
});

test("native app and real Fleet ledger on an untouched Git checkout", async (t) => {
  const state = home(),
    root = join(state, "trusted"),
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
  const grant = enableWorkspace(fleet.db);
  let flash = 0;
  const sender = new Sender(
    spend,
    () => assert.fail(),
    {},
    {
      async turn(b, raw) {
        flash++;
        const p = JSON.parse(raw);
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
  const server = nativeServer(fleet, spend).listen(0, "127.0.0.1");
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
  let delayed;
  const site = await startServer(state, async (b) => {
    const raw = JSON.stringify(b);
    if (raw.includes("absence control")) return "UNVERIFIED";
    if (b.tools?.length) {
      assert(!raw.includes("RAW "));
      if (flash === 0) assert(!raw.includes("rate " + value));
      return {
        tool: "investigate",
        args: {
          questions: [
            "How is the ticket fee computed?",
            "Which value is used by default?",
          ],
        },
      };
    }
    if (raw.includes("RAW ")) {
      assert.equal(b.model, model("sol").id);
      return JSON.stringify({
        brief: "rate " + value,
        citations: ["lib/cost.js:1"],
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
    url,
    controller: "http://127.0.0.1:" + server.address().port + "/investigate",
  };
  writeFileSync(
    join(config, "opencode.json"),
    JSON.stringify({ ...workspaceProfile(), providers: undefined }),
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
      .map((line) => JSON.parse(line));
  const briefs = events().filter((e) => e.action === "brief");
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
  assert(!failure.includes("STALE RESULT"));
  assert.match(failure, /Selection|Stale/);
  assert.equal(events().filter((e) => e.action === "released").length, 3);
  assert.equal(pods.size, 0);
  assert.equal(git("status", "--porcelain"), "");
  assert(!existsSync(join(directory, ".opencode")));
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
  assert.equal(events().filter((e) => e.action === "released").length, 3);
});
