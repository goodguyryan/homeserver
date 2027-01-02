import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { renameSync, statSync } from "node:fs";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { Session } from "../managed/dist/contract.js";
import { Fleet } from "../managed/dist/fleet.js";
import { Hosted } from "../managed/dist/hosted.js";
import { sampleProject } from "../managed/dist/importAudit.js";
import {
  enableWorkspace,
  nativeServer,
} from "../managed/dist/investigation.js";
import { template } from "../managed/dist/kube.js";
import { Sender } from "../managed/dist/relay.js";
import { home, model, startServer } from "../managed/dist/server.js";
import { workspaceProfile } from "../native/profile.mjs";

test("guarded chat authorizes a TypeScript change, reviews the exact digest and keeps it after reconnect", async (t) => {
  assert(process.env.OPENCODE_TEST_BINARY);
  const state = home(),
    root = join(state, "investigations"),
    config = join(root, ".opencode"),
    directory = join(root, "compiler-regression"),
    log = join(state, "audit");
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "core.autocrlf=false",
        ...args,
      ],
      { cwd: directory, encoding: "utf8" },
    ).trim();
  const cache = resolve(".");
  mkdirSync(join(config, "plugins"), { recursive: true });
  for (const [name, text] of Object.entries(sampleProject(cache))) {
    const file = join(directory, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "baseline");
  const revision = git("rev-parse", "HEAD");
  writeFileSync(join(directory, "local.txt"), "local");
  writeFileSync(join(directory, "src/index.ts"), "dirty");
  const original = git("status", "--porcelain");
  const pods = new Map(),
    sessions = new Map(),
    roles = [];
  const image =
    "ghcr.io/goodguyryan/homeserver-opencode@sha256:" + "a".repeat(64);
  const fleet = new Fleet(
    join(state, "db"),
    {
      async list() {
        return [...pods.values()];
      },
      async create(l) {
        assert.equal(l.gb, ["flash", "tester"].includes(l.role) ? 4 : 2);
        const pod = template(l, image),
          id = randomUUID();
        for (const value of Object.values(pod.metadata.labels))
          assert.match(value, /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,61}[a-zA-Z0-9]$/);
        pod.metadata.uid = id;
        pod.status = { phase: "Running", podIP: "127.0.0.1" };
        pods.set(l.name, pod);
        roles.push(l.role);
        const args = [home(), id, l.generation, l.role, cache];
        if (l.role === "tester") {
          // Synchronous tsc and project checks must never block the simulated
          // controller's event loop or the concurrent reviewer's challenges.
          const w = new Worker(new URL("./tester.mjs", import.meta.url), {
            workerData: args,
          });
          sessions.set(id, {
            async run(assignment) {
              const result = once(w, "message");
              w.postMessage(assignment);
              return (await result)[0];
            },
          });
          t.after(() => w.terminate());
        } else sessions.set(id, new Session(...args));
        return pod;
      },
      async remove(l) {
        pods.delete(l.name);
      },
      async deliver(pod, a) {
        return sessions.get(pod.metadata.uid).run(a);
      },
    },
    image,
  );
  const app = new Hosted(state, fleet),
    spend = app.desk.spend;
  fleet.db.run("UPDATE switch SET enabled=1");
  const grant = enableWorkspace(fleet.db);
  let primary = 0,
    revokeDuringSend = false,
    revise = false,
    actions = [],
    calls = 0;
  const sender = new Sender(
    spend,
    () => assert.fail(),
    {},
    {
      async turn(b, text) {
        calls++;
        const p = JSON.parse(text);
        const reply = (object) => ({
          id: randomUUID(),
          text: JSON.stringify(object),
        });
        assert(!text.includes("sha512-") && !text.includes("local.txt"));
        if (b.role === "developer") {
          if (revokeDuringSend) {
            assert(p.files["src/audit/runtime.ts"].includes("onlyTypes"));
            const loader = join(config, "plugins/workspace.js");
            renameSync(loader, loader + ".disabled");
          }
          assert(!text.includes("Item319"));
          if (!revokeDuringSend && !revise && !p.observation)
            return reply({ search: "parse" });
          if (!revokeDuringSend && !revise)
            assert.match(p.observation, /src\/parse.ts/);
          if (revise) {
            const path = "src/audit/runtime.ts",
              before = p.files[path];
            assert(before && !p.files["src/legacy.ts"]);
            if (before.includes("onlyTypes")) {
              assert.match(p.goal, /mixed import/);
              const path = "test/imports.test.mjs";
              return reply({
                changes: [
                  {
                    path,
                    after:
                      p.files[path] +
                      "assert.equal(imports('import {type A} from \"pkg\";'),0);\nassert.equal(imports('import {type A,b} from \"pkg\";'),1);\n",
                  },
                ],
              });
            }
            return reply({
              changes: [
                {
                  path,
                  after:
                    before.replace(
                      "!d.importClause?.isTypeOnly",
                      "!d.importClause?.isTypeOnly && !onlyTypes(d.importClause)",
                    ) +
                    "function onlyTypes(c:ts.ImportClause|undefined){const b=c?.namedBindings;return !!(b && !c?.name && ts.isNamedImports(b) && b.elements.length && b.elements.every(x=>x.isTypeOnly));}\n",
                },
              ],
            });
          }
          return reply({
            changes: [
              {
                path: "src/index.ts",
                after: 'export {imports} from "./audit/runtime.js";\n',
              },
              { path: "src/legacy.ts", after: null },
              {
                path: "src/audit/runtime.ts",
                after:
                  'import ts from "typescript";\nimport {parse} from "../parse.js";\nexport const imports=(s:string)=>parse(s).statements.filter(ts.isImportDeclaration).filter(d=>!d.importClause?.isTypeOnly).length;\n',
              },
            ],
          });
        }
        if (b.role === "reviewer") {
          assert(p.files["src/audit/runtime.ts"].includes("isTypeOnly"));
          assert(p.original["src/legacy.ts"]);
          return reply({
            issues:
              revise && !p.files["test/imports.test.mjs"].includes("type A,b")
                ? ["Add a mixed import regression."]
                : [],
          });
        }
        assert.equal(b.role, "flash");
        if (!p.context) return reply({ search: ["src/index.ts"] });
        return reply({
          finding: "RAW explorer evidence",
          citations: ["src/index.ts:1"],
        });
      },
    },
  );
  const server = nativeServer(fleet, spend, false, cache).listen(
    0,
    "127.0.0.1",
  );
  await once(server, "listening");
  const enrollment = crypto.randomUUID();
  assert(!fleet.db.one("SELECT 1 FROM native_enrollment"));
  fleet.db.run(
    "INSERT INTO native_enrollment VALUES(?,'compiler-regression',?,'{}')",
    grant.workspace,
    enrollment,
  );
  let running = true;
  const ticks = (async () => {
    while (running) {
      await app.tick();
      await sender.next();
      await wait(10);
    }
  })();
  t.after(async () => {
    running = false;
    await ticks;
    server.close();
    if (process.env.DEBUG_WORKSPACE) {
      if (existsSync(log)) console.log(readFileSync(log, "utf8").slice(-2700));
      console.log("roles", roles, "calls", calls, "fleet", fleet.fault);
      console.log(fleet.db.all("SELECT role,phase,terminal FROM leases"));
    }
    fleet.ledger.close();
  });
  const site = await startServer(state, async (b) => {
    assert.equal(b.model, model("sol").id);
    const raw = JSON.stringify(b),
      last = JSON.stringify(b.input.at(-1));
    if (b.tools?.length) {
      const name = b.tools[0].name;
      if (name === "investigate")
        return {
          tool: name,
          args: {
            explorerGB: 4,
            questions: [
              "Where are imports counted?",
              "Which test checks runtime imports?",
              ...(revise ? ["What does the parser expose?"] : []),
            ],
          },
        };
      assert.equal(name, "change");
      const action = actions.shift();
      assert(action);
      primary++;
      return {
        tool: name,
        args: {
          action,
          developer: 1,
          developerGB: 2,
          testerGB: 4,
          reviewerGB: 2,
          order: revise ? "review-first" : "parallel",
          reason:
            action === "correct"
              ? "Add type-only and mixed import regressions."
              : "Count runtime imports only. The tests must verify type-only imports are excluded.",
        },
      };
    }
    if (last.includes("RAW explorer evidence") || last.includes("verdict")) {
      const input = b.input.at(-1).content;
      const packet = JSON.parse(
        typeof input === "string" ? input : input[0].text,
      );
      const citations = packet.reports.map((r) => r.evidence[0].id);
      if (last.includes("verdict")) {
        assert.deepEqual(packet.citationsRequired, citations);
        assert.deepEqual(citations, ["R1.1", "R2.1"]);
        assert(
          packet.reports.every(
            (r) => r.evidence[0].raw.verdict.evidence.length === 1,
          ),
        );
      }
      return JSON.stringify({
        brief: "Only runtime imports should count.",
        citations,
        disagreements: last.includes("Add a mixed import")
          ? "The reviewer requests a mixed import regression."
          : "none",
      });
    }
    assert(!raw.includes("RAW explorer evidence"));
    return last.includes("candidate-")
      ? "Local branch kept"
      : "Reviewed candidate";
  });
  t.after(() => site.close());
  const url =
    JSON.parse(readFileSync(join(state, "config", "opencode", "opencode.json")))
      .providers.openai.settings.baseURL + "/responses";
  mkdirSync(join(state, "access"));
  const stat = statSync(join(directory, ".git"), { bigint: true });
  writeFileSync(
    join(state, "access", "compiler-regression.json"),
    JSON.stringify({
      project: "compiler-regression",
      workspace: grant.workspace,
      enrollment,
      identity: stat.dev + ":" + stat.ino,
    }),
  );
  const fixture = {
    url,
    development: true,
    controller: "http://127.0.0.1:" + server.address().port + "/investigate",
  };
  writeFileSync(
    join(config, "opencode.json"),
    JSON.stringify({ ...workspaceProfile(), providers: undefined }),
  );
  writeFileSync(
    join(config, "plugins/workspace.js"),
    "import {appendFileSync} from 'node:fs'; import {workspacePlugin} from " +
      JSON.stringify(new URL("../native/workspace.mjs", import.meta.url).href) +
      ";export default workspacePlugin(" +
      JSON.stringify({ ...grant, root, state, version: "test" }) +
      ",{..." +
      JSON.stringify(fixture) +
      ",log:s=>appendFileSync(" +
      JSON.stringify(log) +
      ",s+'\\n')});",
  );
  let api = site.api;
  const q = {
    sessionID: (
      await api.session.create({
        location: { directory },
        agent: "coordinator",
        model: model("sol"),
      })
    ).id,
  };
  const prompt = async (text, finish = "stop") => {
    await api.session.prompt({ ...q, text });
    await api.experimental.session.wait(q, {
      signal: AbortSignal.timeout(180000),
    });
    const messages = await api.session.context(q);
    const last = messages.findLast((m) => m.type === "assistant");
    assert.equal(last.finish, finish, JSON.stringify(last).slice(-460));
    return JSON.stringify(messages);
  };
  actions = ["staff", "accept"];
  const answer = await prompt(
    "Please fix runtime import counting so type-only imports are excluded.",
  );
  assert.equal(primary, 2);
  assert.equal(calls, 7);
  assert.deepEqual(roles.slice(0, 4), [
    "flash",
    "flash",
    "tester",
    "developer",
  ]);
  assert.deepEqual(roles.slice(4).sort(), ["reviewer", "tester"]);
  assert.match(answer, /321 !== 1/);
  assert.match(answer, /diff --git/);
  const saved = () =>
    JSON.parse(
      JSON.parse(readFileSync(join(state, q.sessionID + ".json"))).payload,
    );
  const { accepted: first, sol } = saved();
  assert(first && sol !== q.sessionID);
  revise = true;
  actions = ["staff", "correct", "accept"];
  const revisionReply = await prompt(
    "Revise the candidate to exclude inline type-only imports, preserving mixed imports.",
  );
  assert.match(revisionReply, /reviewer requests a mixed/);
  const { accepted } = saved();
  assert.equal(saved().sol, sol);
  assert.notEqual(first.digest, accepted.digest);
  assert.equal(calls, 17);
  assert.deepEqual(roles.slice(6), [
    "flash",
    "flash",
    "flash",
    "tester",
    "developer",
    "reviewer",
    "tester",
    "reviewer",
    "tester",
  ]);
  t.diagnostic("First " + first.digest + " revised " + accepted.digest);
  assert.equal(git("branch", "--list", "candidate-*"), "");
  const { OpenCode } = await import(
    "../managed/node_modules/@opencode/client/dist/promise/index.js"
  );
  api = OpenCode.make(site.connection);
  await api.session.get(q);
  fleet.db.run("DELETE FROM native_enrollment");
  actions = ["keep"];
  await prompt("Keep it on a separate local branch.", "error");
  assert.deepEqual(actions, []);
  assert.equal(git("branch", "--list", "candidate-*"), "");
  assert.equal(saved().accepted.digest, accepted.digest);
  fleet.db.run(
    "INSERT INTO native_enrollment VALUES(?,'compiler-regression',?,'{}')",
    grant.workspace,
    enrollment,
  );
  actions = ["keep"];
  await prompt("Keep it on a separate local branch.");
  const branch = "candidate-" + accepted.digest.slice(0, 12);
  assert.match(git("show", branch + ":src/audit/runtime.ts"), /onlyTypes/);
  assert.match(git("show", branch + ":test/imports.test.mjs"), /type A,b/);
  assert.equal(git("rev-parse", "HEAD"), revision);
  assert.equal(git("status", "--porcelain"), original);
  for (let i = 0; i < 100 && fleet.leases("released IS NULL").length; i++)
    await wait(40);
  assert.equal(pods.size, 0);
  assert.equal(fleet.leases("released IS NULL").length, 0);
  assert.equal(calls, 17);
  t.diagnostic("Kept " + branch + " and preserved dirty and untracked files");

  // Revoke readiness while the simulated provider has the developer request.
  // The late answer must never start verification or trigger another send.
  revise = false;
  revokeDuringSend = true;
  actions = ["staff"];
  const before = roles.length;
  await prompt(
    "Start from " + branch + ", improve reporting for type-only declarations.",
    "error",
  );
  for (let i = 0; i < 250 && fleet.leases("released IS NULL").length; i++)
    await wait(40);
  assert.deepEqual(roles.slice(before), [
    "flash",
    "flash",
    "tester",
    "developer",
  ]);
  assert.equal(calls, 22);
  assert.equal(
    fleet.db.one(
      "SELECT state FROM provider_queue WHERE op='change' ORDER BY rowid DESC LIMIT 1",
    ).state,
    "blocked",
  );
  assert(
    !fleet.db.one(
      "SELECT 1 FROM change_ticket JOIN tasks USING(task) WHERE state='open'",
    ),
  );
  assert.equal(
    fleet.db.one("SELECT state FROM inference_policy").state,
    "paused",
  );
  assert.equal(pods.size, 0);
  assert.equal(fleet.leases("released IS NULL").length, 0);
  assert.equal(git("branch", "--list", "candidate-*"), branch);
  assert.equal(git("status", "--porcelain"), original);
});
