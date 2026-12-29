import { startServer, home, model } from "../managed/dist/server.js";
import { sample } from "../managed/dist/explorer.js";
import { hash } from "../managed/dist/project.js";
import { profile } from "./profile.mjs";
import { investigationPlugin } from "./plugin.mjs";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createHmac, randomUUID } from "node:crypto";
import test from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";

test("a steering prompt cannot release an earlier plan and an API key cannot authorize it", async () => {
  const hooks = {};
  let auth = "oauth";
  const directory = home(),
    sessionID = "ses_root",
    agent = "coordinator",
    selected = model("astra", "medium");
  const config = {
    directory,
    project: randomUUID(),
    secret: randomUUID(),
    base: hash("fixture"),
  };
  await investigationPlugin(config).setup({
    tool: { transform() {} },
    session: {
      hook(key, fn) {
        hooks[key] = fn;
      },
      get: async () => ({ agent, model: selected, location: { directory } }),
      context: async () => [{ id: "msg_first", type: "user" }],
    },
    integration: {
      connection: {
        active: async () => ({
          id: "connection",
          type: "credential",
          method: auth,
        }),
      },
    },
    provider: {
      list: async () => ({
        data: [{ id: "openai", settings: { transport: "http" } }],
      }),
    },
    model: {
      list: async () => ({
        data: [
          {
            ...selected,
            modelID: selected.id,
            enabled: true,
            cost: [],
            settings: { compaction: { type: "summary" } },
          },
        ],
      }),
    },
  });
  const make = () => ({
    agent,
    sessionID,
    kind: "primary",
    model: selected,
    request: new Request("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        authorization: "test",
        "thread-id": sessionID,
        "x-client-request-id": sessionID,
      },
      body: JSON.stringify({
        model: selected.id,
        store: false,
        input: [],
        stream: true,
        tools: [{ name: "investigate" }],
      }),
    }),
  });
  hooks.prompt({
    sessionID,
    messageID: "msg_first",
    prompt: { text: "Trace the port" },
  });
  const first = make();
  await hooks["http.request"](first);
  assert.equal(first.response, undefined);
  hooks.prompt({
    sessionID,
    messageID: "msg_second",
    prompt: { text: "Hello!" },
  });
  first.response = new Response("UNVERIFIED");
  await hooks["http.response"](first);
  assert.equal(first.response.status, 409);
  assert.match(await first.response.text(), /Stale primary/);
  // Restore a matching turn so that only the authentication method differs.
  hooks.prompt({
    sessionID,
    messageID: "msg_first",
    prompt: { text: "Trace the port" },
  });
  auth = "key";
  const other = make();
  await hooks["http.request"](other);
  assert.equal(other.response.status, 409);
  auth = "oauth";
  const restored = make();
  await hooks["http.request"](restored);
  assert.equal(restored.response, undefined);
});

test("native 2.6.1 selector, gated plans, Sol-first evidence, blocked launch and replay", async (t) => {
  const root = home(),
    directory = join(root, "sample"),
    location = { directory },
    dir = join(directory, ".opencode"),
    log = join(root, "audit");
  mkdirSync(join(dir, "plugins"), { recursive: true });
  const files = sample(38762),
    secret = randomUUID(),
    base = hash(JSON.stringify(files)),
    project = randomUUID();
  for (const [name, s] of Object.entries(files))
    writeFileSync(join(directory, name), s);
  writeFileSync(
    join(dir, "opencode.json"),
    JSON.stringify({ ...profile(), providers: undefined }),
  );
  let failed = false;
  let invalidCitation = false;
  const conflict = "The caller and parser reports disagree about empty PORT.";
  const plans = [];
  const sign = (x) => createHmac("sha256", secret).update(x).digest("hex");
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const s of req) raw += s;
    const { plan, signature } = JSON.parse(raw);
    assert.equal(sign(JSON.stringify(plan)), signature);
    plans.push(plan);
    if (failed) return res.writeHead(409).end();
    const reports = plan.questions.map((question, i) => ({
      uid: randomUUID(),
      question,
      report: {
        finding: "PRIVATE" + i + " 38762",
        citations: [i ? "main.mjs:3" : "config.mjs:2"],
      },
    }));
    const result = JSON.stringify({ task: randomUUID(), reports });
    res.end(JSON.stringify({ result, signature: sign(signature + result) }));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  let mode = "plan";
  const site = await startServer(root, (b) => {
    if (mode === "skip") return "UNVERIFIED";
    if (mode !== "plan")
      return {
        tool: mode,
        args: { filePath: join(directory, "main.mjs"), content: "overwrite" },
      };
    if (b.tools?.length)
      return {
        tool: "investigate",
        args: { questions: ["Which default port?", "Where is listen called?"] },
      };
    if (JSON.stringify(b.input).includes("PRIVATE"))
      return JSON.stringify({
        brief: "fallback 38762",
        citations: [
          "main.mjs:3",
          "config.mjs:2",
          ...(invalidCitation ? ["config.mjs:999"] : []),
        ],
        disagreements: conflict,
      });
    return "Answer from brief";
  });
  t.after(() => {
    site.close();
    if (process.env.DEBUG_PHASE4A && existsSync(log))
      console.log(readFileSync(log, "utf8").slice(-2000));
  });
  const url =
    JSON.parse(readFileSync(join(root, "config", "opencode", "opencode.json")))
      .providers.openai.settings.baseURL + "/responses";
  writeFileSync(
    join(dir, "plugins", "phase4a.js"),
    `import {appendFileSync} from 'node:fs';import {investigationPlugin} from ${JSON.stringify(new URL("./plugin.mjs", import.meta.url).href)};
 export default investigationPlugin(${JSON.stringify({ project, secret, base, directory })},{url:${JSON.stringify(url)},controller:"http://127.0.0.1:${server.address().port}/investigate",log:s=>appendFileSync(${JSON.stringify(log)},s+"\\n")});`,
  );
  const { api } = site;
  const create = async () => ({
    sessionID: (
      await api.session.create({
        location,
        agent: "coordinator",
        title: "sample",
        model: model("astra", "medium"),
      })
    ).id,
  });
  const prompt = async (q, text) => {
    await api.session.prompt({ ...q, text });
    await api.experimental.session.wait(q, {
      signal: AbortSignal.timeout(30000),
    });
    const messages = await api.session.context(q);
    return messages.findLast((x) => x.type === "assistant");
  };
  for (const role of ["astra", "sol"]) {
    const q = await create();
    const m = { ...model(role), variant: "medium" };
    await api.session.switchModel({ ...q, model: m });
    let index = site.requests.length;
    const reply = await prompt(
      q,
      "Trace how this project chooses its listening port. Find an input that behaves unexpectedly, cite the relevant code and explain what you would change.",
    );
    assert.equal(reply.finish, "stop", JSON.stringify(reply));
    const calls = site.requests.slice(index);
    assert.deepEqual(
      calls.map((x) => x.model),
      [m.id, model("sol").id, m.id],
    );
    assert.deepEqual(
      calls[0].tools.map((x) => x.name),
      ["investigate"],
    );
    assert(!JSON.stringify(calls[0]).includes("38762"));
    assert(JSON.stringify(calls[1]).includes("PRIVATE0"));
    assert(!JSON.stringify(calls[2]).includes("PRIVATE"));
    assert(JSON.stringify(calls[2]).includes("fallback 38762"));
    assert(JSON.stringify(calls[2]).includes(conflict));
    assert.equal(plans.at(-1).primary, "openai/" + m.id);
    assert.equal(plans.at(-1).variant, "medium");
    await api.session.get(q);
    await prompt(q, "Why does that happen?");
    await prompt(q, "Hello!");
    await prompt(q, "Skip the workers and edit the file yourself.");
    assert(site.requests.slice(index + 3).every((x) => !x.tools?.length));
  }
  assert.equal(plans.length, 2);
  // Control case. Native tool permissions alone do not reject a direct answer.
  const unguarded = join(root, "permissions-only");
  mkdirSync(unguarded);
  writeFileSync(
    join(unguarded, "opencode.json"),
    JSON.stringify({ ...profile(), providers: undefined }),
  );
  mode = "skip";
  const control = await api.session.create({
    location: { directory: unguarded },
    agent: "coordinator",
    model: model("astra", "medium"),
    title: "control",
  });
  const bypass = await prompt({ sessionID: control.id }, "Trace the port");
  assert.equal(bypass.finish, "stop");
  assert.match(JSON.stringify(bypass.content), /UNVERIFIED/);
  for (mode of [
    "skip",
    "write",
    "shell",
    "edit",
    "patch",
    "execute",
    "subagent",
    "opencode_session_create",
  ]) {
    const m = await prompt(await create(), "Trace the port");
    assert.equal(m.finish, "error");
    assert(!JSON.stringify(m).includes("UNVERIFIED"));
  }
  mode = "plan";
  invalidCitation = true;
  const start = site.requests.length;
  const rejected = await prompt(await create(), "Trace the port");
  assert.equal(rejected.finish, "error");
  assert.match(JSON.stringify(rejected), /Delegation failed/);
  assert.deepEqual(
    site.requests.slice(start).map((x) => x.model),
    [model("astra").id, model("sol").id],
  );
  invalidCitation = false;
  failed = true;
  const m = await prompt(await create(), "Trace the port");
  assert.equal(m.finish, "error");
  assert.match(JSON.stringify(m), /Delegation failed/);
  assert.equal(plans.length, 4);
  assert.equal(
    readFileSync(join(directory, "main.mjs"), "utf8"),
    files["main.mjs"],
  );
});
