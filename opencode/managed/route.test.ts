import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { startServer, home, models, model } from "./server.js";
import { fixture, files, brief, explore, validateBrief } from "./routing.js";
import { Local, type Worker } from "./runner.js";
test("native detector, ordinary profile, private roots and compaction", async (t) => {
  let native = true,
    launch = 0;
  const site = await startServer(home(), async (b) => {
    const raw = JSON.stringify(b.messages ?? b.input);
    if (
      b.model === model("flash").id &&
      b.messages &&
      raw.includes("investigate ")
    )
      return explore(b, raw.includes("investigate config") ? 1 : 0);
    if (b.model === model("sol").id) return JSON.stringify(brief);
    if (native && b.model === model("astra").id && launch < 2) {
      const file = files[launch++];
      return {
        tool: "subagent",
        args: {
          agent: "flash",
          description: "Inspect one file",
          prompt: "investigate " + file,
        },
      };
    }
    const template = raw.includes("</template>")
      ? raw.split("<template>").at(-1)?.split("</template>")[0]
      : undefined;
    if (template)
      return template
        .split("\\n")
        .filter((line) => line.startsWith("#"))
        .map((line) => line + "\n- (none)")
        .join("\n\n");
    return "acknowledged";
  });
  t.after(site.close);
  const { api, baseline, normal, managed, requests } = site;
  const first = fixture(baseline.directory);
  const a = await api.session.create({
    location: baseline,
    agent: "astra",
    model: model("astra"),
    title: "baseline",
  });
  const root = { sessionID: a.id };
  await api.session.prompt({ ...root, text: "compare ports" });
  const hits = (value: unknown, marks: string[]) =>
    marks.filter((x) => JSON.stringify(value).includes(x)).length;
  const sent = (role: "astra" | "sol") =>
    requests.filter((r) => r.model === model(role).id);
  for (let i = 0; i < 600 && hits(sent("astra"), first.marks) < 2; i++)
    await delay(100);
  assert.equal(hits(sent("astra"), first.marks), 2);
  await api.experimental.session.wait(root);
  const reports = (await api.session.context(root)).filter(
    (m) => m.type === "synthetic" && m.metadata?.source === "subagent",
  );
  assert.equal(hits(reports, first.marks), 2);
  first.check();
  const agents = async (location: typeof baseline) =>
    (await api.agent.list({ location })).data.map((a) => a.id).sort();
  assert.deepEqual(await agents(baseline), [
    "astra",
    "compaction",
    "flash",
    "sol",
    "summary",
    "title",
  ]);
  const normalSession = await api.session.create({
    location: normal,
    title: "ordinary",
    agent: "build",
    model: model("astra"),
  });
  await api.session.prompt({
    sessionID: normalSession.id,
    text: "explain ports",
  });
  await api.experimental.session.wait({ sessionID: normalSession.id });
  const ordinary = await agents(normal);
  assert(
    ordinary.includes("build") && !ordinary.includes("astra"),
    JSON.stringify(ordinary),
  );
  native = false;
  const { marks, check } = fixture(managed.directory);
  const runner = new Local(site);
  const make = async (role: Worker["role"]) => {
    const w = {
      id: "ses_" + randomUUID().replaceAll("-", ""),
      role,
      effort: "high",
    };
    await runner.start(w);
    return w;
  };
  const ask = async (w: Worker, text: string) => {
    const id = "msg_" + randomUUID().replaceAll("-", "");
    await runner.followUp(w, id, text);
    return (await runner.result(w, id)).text;
  };
  const astra = await make("astra");
  await ask(astra, "plan");
  const catalog = (await api.model.list({ location: managed })).data.map(
    (m) => m.providerID + "/" + m.id,
  );
  for (const id of Object.values(models)) assert(catalog.includes(id), id);
  assert(!catalog.includes("deepseek/deepseek-v4-pro"));
  const sol = await make("sol");
  const workers = await Promise.all(files.map(() => make("flash")));
  const originals = await Promise.all(
    workers.map((w, i) => ask(w, "investigate " + files[i])),
  );
  const digest = validateBrief(await ask(sol, JSON.stringify(originals)));
  assert.equal(hits(sent("sol"), marks), 2);
  assert.throws(() => validateBrief("{}"));
  assert.throws(() =>
    validateBrief(JSON.stringify({ ...brief, marker: marks[0] })),
  );
  await ask(astra, JSON.stringify(digest));
  await ask(workers[0], "verify again");
  const q = { sessionID: astra.id };
  assert.equal(hits(await api.session.context(q), marks), 0);
  await api.session.compact(q);
  await api.experimental.session.wait(q, {
    signal: AbortSignal.timeout(15000),
  });
  const history = await api.session.context(q);
  assert(
    history.some((m) => m.type === "compaction" && m.status === "completed"),
    JSON.stringify(history).slice(-600),
  );
  // A deferred worker report after compaction must still go through Sol.
  const deferred = randomUUID();
  const later = validateBrief(
    await ask(sol, JSON.stringify({ deferred, report: originals[0] })),
  );
  assert.equal(hits(sent("sol").at(-1), [deferred]), 1);
  await ask(astra, JSON.stringify(later));
  marks.push(deferred);
  assert.equal(hits(await api.session.context(q), marks), 0);
  assert.equal(hits(sent("astra"), marks), 0);
  assert(sent("astra").at(-1)?.reasoning?.effort === "high");
  check();
});
