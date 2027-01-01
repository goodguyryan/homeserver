import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { Fleet } from "./fleet.js";
import { Hosted } from "./hosted.js";
import {
  type Assignment,
  type Receipt,
  inputDigest,
  Session,
  verifyReceipt,
} from "./contract.js";
import { type Cluster, type Pod, template, validatePod } from "./kube.js";
import { next, demand, type Lease } from "./pool.js";
import { home } from "./server.js";
import { greeting } from "./fixture.js";
import { hash } from "./project.js";

const image =
  "ghcr.io/goodguyryan/homeserver-opencode@sha256:" + "a".repeat(64);
const item = (
  gb: number,
  role: Lease["role"] = "flash",
  task = randomUUID() as string,
): Lease => ({
  session: randomUUID(),
  task,
  gb,
  role,
  name: "oc-" + randomUUID(),
  generation: randomUUID(),
  uid: null,
  phase: "owned",
  created: 1,
  expires: 100,
  skips: 0,
  lanes: 1,
  trial: 0,
});
for (const sizes of [
  Array(10).fill(2),
  Array(5).fill(4),
  [2, 2, 2, 2, 4, 4, 4],
]) {
  test("decimal pool " + sizes.join("+"), () => {
    const active: Lease[] = [];
    const queue = [...sizes, 2].map((n) => item(n));
    while (queue.length > 1) {
      const c = next(active, queue)!;
      assert.equal(c.lease, queue.shift());
      active.push(c.lease);
      assert(demand(active) <= 20);
    }
    assert.equal(demand(active), 20);
    active[0].phase = "ending";
    assert(!next(active, queue));
    active.shift();
    assert.equal(next(active, queue)?.lease, queue[0]);
  });
}
test("one backfill, final slot contention and dependency headroom", () => {
  const active = Array.from({ length: 9 }, () => item(2)),
    heavy = item(4),
    small = item(2);
  assert.equal(next(active, [heavy, small])?.skipped, heavy);
  heavy.skips++;
  active.push(small);
  assert(!next(active, [heavy, item(2)]));
  active.pop();
  assert(!next(active, [heavy, item(2)]));
  active.pop();
  assert.equal(next(active, [heavy, small])?.lease, heavy);
  const dev = [
    item(4, "developer"),
    item(4, "developer"),
    item(4, "developer"),
  ];
  assert.equal(demand(dev), 18);
  assert(!next(dev, [item(4, "developer")]));
  const t = item(2, "tester", dev[2].task);
  assert.equal(next(dev, [heavy, t])?.lease, t);
  assert.equal(demand([...dev, t]), 18);
  assert.throws(() => demand([item(3)]));
});
test("native change task IDs fit worker labels without losing identity", () => {
  const explorer = item(2);
  assert.equal(template(explorer, image).metadata.labels.run, explorer.task);
  for (const role of ["tester", "developer", "reviewer"] as const) {
    const lease = item(role === "developer" ? 4 : 2, role, "ff".repeat(32));
    lease.generation = "c-" + "a".repeat(58);
    lease.name = "oc-" + lease.generation;
    const pod = template(lease, image);
    for (const value of Object.values(pod.metadata.labels)) {
      assert(value.length <= 63, "oversize Kubernetes label: " + value.length);
      assert.match(value, /^[a-zA-Z0-9]([a-zA-Z0-9_.-]*[a-zA-Z0-9])?$/);
    }
    const live = { ...pod, metadata: { ...pod.metadata, uid: randomUUID() } };
    validatePod(lease, live, image);
    const other = { ...lease, task: lease.task.slice(0, -1) + "0" };
    assert.throws(() => validatePod(other, live, image));
    assert.equal(lease.task, "ff".repeat(32));
  }
});
class Fake implements Cluster {
  pods = new Map<string, Pod>();
  sessions = new Map<string, Session>();
  seen = new Map<string, { a: Assignment; r: Receipt }>();
  ambiguous = false;
  lag = false;
  pending = false;
  refuse = false;
  async list() {
    return [...this.pods.values()];
  }
  async create(l: Lease) {
    assert(!this.pods.has(l.name));
    const obj = template(l, image);
    const uid = randomUUID();
    this.pods.set(l.name, {
      ...obj,
      metadata: { ...obj.metadata, uid },
      status: {
        phase: this.pending ? "Pending" : "Running",
        podIP: "127.0.0.1",
      },
    });
    this.sessions.set(uid, new Session(home(), uid, l.generation, l.role));
    if (this.ambiguous) {
      this.ambiguous = false;
      throw Error("connection lost");
    }
  }
  async remove(l: Lease) {
    const p = this.pods.get(l.name)!;
    assert.equal(l.uid, p.metadata.uid);
    if (this.lag) p.metadata.deletionTimestamp = "now";
    else this.pods.delete(l.name);
  }
  async deliver(p: Pod, a: Assignment) {
    if (this.refuse) throw Error("transport unavailable");
    const session = this.sessions.get(p.metadata.uid)!;
    const r = await session.run(a);
    assert.deepEqual(await session.run(a), r);
    this.seen.set(a.binding.dispatch, { a, r });
    return r;
  }
}
async function setup() {
  const root = home(),
    db = join(root, "db"),
    api = new Fake(),
    fleet = new Fleet(db, api, image),
    app = new Hosted(root, fleet);
  assert.throws(() => app.submit(greeting, "medium", "normal"));
  await app.tick();
  fleet.db.run("UPDATE switch SET enabled=1");
  assert.throws(() => app.submit("chat", "medium", "normal"));
  const until = async (fn: () => boolean) => {
    for (let i = 0; i < 600; i++) {
      await app.tick();
      assert(app.status().allocatedGB <= 20);
      if (fn()) return;
      await wait(12);
    }
    throw Error(JSON.stringify(app.status()));
  };
  const done = () =>
    until(
      () =>
        app.status().jobs.every((j) => !!j.finished) &&
        !app.status().allocatedGB,
    );
  return { app, fleet, api, until, done, db, root };
}
test("fake Kubernetes: unknown create, stale receipt, correction, replacement and durable recovery", async () => {
  const { app, fleet, api, done, db, root } = await setup();
  api.ambiguous = true;
  const id = app.submit(greeting, "medium", "corrections");
  await done();
  const status = app.status(),
    job = status.jobs[0];
  assert.equal(job.state, "accepted");
  assert.equal(job.attempts.length, 4);
  const workers = job.workers;
  assert.equal(workers.filter((w) => w.role === "flash").length, 2);
  assert.equal(workers.length, new Set(workers.map((w) => w.uid)).size);
  assert.deepEqual(
    workers.filter((w) => w.role === "developer").map((w) => w.receipts),
    [3, 1],
  );
  assert.equal(workers.filter((w) => w.role === "tester").length, 4);
  assert.equal(workers.filter((w) => w.role === "reviewer").length, 4);
  assert.equal(api.pods.size, 0);
  assert.equal(api.sessions.size, workers.length);
  const turns = fleet.db.all(
    "SELECT * FROM turns WHERE task=? ORDER BY rowid",
    id,
  );
  const at = (key: string) => turns.findIndex((t) => t.key === key);
  assert(at("brief") > at("explore/1") && at("decision/resolve") > at("brief"));
  assert(
    !turns.some(
      (t) =>
        String(t.key).startsWith("decision/") &&
        String(t.prompt).includes("excerpt"),
    ),
  );
  const { a, r } = [...api.seen.values()].find(
    (x) => x.a.binding.role === "developer",
  )!;
  fleet.receipt(a, r);
  const text = JSON.stringify({ ...JSON.parse(r.text), content: "tamper" });
  assert.throws(() => fleet.receipt(a, { ...r, text, output: hash(text) }));
  for (const key of [
    "uid",
    "base",
    "attempt",
    "generation",
    "task",
    "dispatch",
    "grant",
  ])
    assert.throws(() =>
      verifyReceipt(a, { ...r, binding: { ...r.binding, [key]: "other" } }),
    );
  assert.throws(() => verifyReceipt(a, { ...r, text: "x" }));
  assert.throws(() => verifyReceipt(a, { ...r, text: "x".repeat(170000) }));
  fleet.ledger.close();
  const again = new Fleet(db, api, image),
    restart = new Hosted(root, again);
  await restart.tick();
  assert.deepEqual(restart.status(), status);
  assert.equal(again.ledger.exposure(), api.seen.size);
  again.ledger.close();
});
test("termination lag, cancelled pending pod and foreign object fence", async () => {
  const { app, fleet, api, until } = await setup();
  api.pending = true;
  api.lag = true;
  const id = app.submit(greeting, "medium", "normal");
  await until(() => fleet.leases("phase='owned'").length === 2);
  fleet.stop(id, "cancelled");
  await app.tick();
  assert.equal(app.status().allocatedGB, 4);
  const pod = [...api.pods.values()][0];
  api.pods.clear();
  await app.tick();
  assert.equal(app.status().allocatedGB, 0);
  api.pods.set(pod.metadata.name, pod);
  await app.tick();
  assert(!fleet.enabled && !fleet.ready);
  assert(!api.seen.size);
  await wait(210);
  fleet.ledger.close();
});
test("unexpected effective resources, volumes, UID and model overrides fail closed", async () => {
  const l = item(2),
    fake = new Fake();
  await fake.create(l);
  const p = (await fake.list())[0];
  validatePod(l, p, image);
  for (const change of [
    { overhead: { memory: "1M" } },
    { containers: [...p.spec.containers, ...p.spec.containers] },
    { hostNetwork: true },
    { automountServiceAccountToken: true },
    { volumes: [] },
  ]) {
    assert.throws(() =>
      validatePod(l, { ...p, spec: { ...p.spec, ...change } }, image),
    );
  }
  assert.throws(() => validatePod({ ...l, uid: "old" }, p, image));
  assert.throws(() => template({ ...l, gb: 5 }, image));
});
for (const fault of ["budget", "grant", "transport", "lost", "expiry"]) {
  test("stops without retry on " + fault, async () => {
    const { app, fleet, api, done, until } = await setup();
    if (fault === "budget") fleet.ledger.unknown();
    if (fault === "transport") api.refuse = true;
    app.submit(greeting, "high", "normal");
    if (fault === "grant") {
      await app.tick();
      await wait(50);
      assert(fleet.leases("phase='queued'").length > 0);
      fleet.db.run("UPDATE workers SET receipt=NULL WHERE role='flash'");
    }
    if (fault === "lost" || fault === "expiry") {
      api.pending = true;
      await until(() => fleet.leases("phase='owned'").length > 0);
      if (fault === "lost") api.pods.clear();
      else fleet.db.run("UPDATE leases SET expires=0");
    }
    await done();
    assert(app.status().jobs[0].error);
    assert(!api.seen.size);
    assert.equal(fleet.db.all("SELECT * FROM attempts").length, 0);
    assert(api.sessions.size <= 2);
    await wait(200);
    fleet.ledger.close();
  });
}

import {
  synthetic,
  objectives,
  type Case,
  type Tree,
  workspace,
  digest,
} from "./candidate.js";
import { Desk, scope } from "./desk.js";
import { month, Spend } from "./spend.js";
import { FlashSender } from "./inference.js";
import type { Runner } from "./runner.js";
import { git } from "./project.js";
import { register, projectCalls } from "./profiles.js";
import {
  projectPlan,
  bindProject,
  authority as installAuthority,
  connection,
} from "./authority.js";
import { startServer, model } from "./server.js";
import { packet } from "./script.js";
import { comparison, type Observation } from "./comparison.js";
const matched: Observation[] = [];

function solution(files: Tree, scenario: Case, defect: boolean) {
  const next = { ...files };
  if (scenario === "bug") {
    next["loader.mjs"] =
      'export const label = "Service"\nexport function port(env, config) { const x = env ?? config ?? 8080; if(!/^[0-9]+$/.test(String(x)) || +x < ' +
      (defect ? "0" : "1") +
      ' || +x > 65535) throw Error("Invalid port"); return +x }\n';
  } else {
    next["loader.mjs"] = next["loader.mjs"].replace("Service", "Gateway");
    if (scenario === "multi")
      for (const file of Object.keys(next))
        next[file] = next[file]
          .replace("Service", "Gateway")
          .replace("8080", "8081");
  }
  return next;
}
// The worker filter denies even loopback. Run the authenticated client separately
// and exercise all three projects via the same Desk and queue without sockets.
for (const variant of [
  "bug",
  "trivial",
  "multi",
  "hosted",
  "recovery",
  "review",
  "correction",
] as const) {
  const recovery = variant === "recovery",
    review = variant === "review",
    correction = variant === "correction",
    http = variant === "hosted" || recovery || review || correction;
  const scenario: Case = http ? "bug" : variant;
  test(
    correction
      ? "hosted refusal stays declined, one owner continuation gets a distinct patch, grant and checks"
      : review
        ? "hosted review resolves conflicting findings and resumes a single-hash tester report without repeated sends"
        : recovery
          ? "hosted recovery reads the original Astra plan once without resending"
          : http
            ? "hosted project submission, correction, reload and verified patch"
            : "offline managed project, correction, replay and reconnect: " +
              scenario,
    async (t) => {
      const observations: Observation[] = http ? [] : matched;
      const { api, fleet, root } = await setup();
      t.after(() => fleet.ledger.close());
      const { profile, path } = synthetic(root, scenario);
      const desk = managedDesk(fleet);
      const separate = new SenderStore(join(root, "db"));
      t.after(() => separate.db.close());
      const authority = new Spend(separate);
      register(separate, profile);
      const req = {
        id: randomUUID(),
        repo: profile.repo,
        base: profile.base,
        objective: objectives[scenario],
        effort: "medium" as const,
        criteria: "Preserve overrides",
      };
      const turns = new Map<string, string>(),
        marker = "private-report-" + randomUUID();
      if (correction)
        fleet.db.db.exec(
          "CREATE TRIGGER legacy_shape BEFORE INSERT ON turns WHEN NEW.key='correction/1' BEGIN SELECT RAISE(ABORT,'legacy refusal'); END;",
        );
      if (review)
        fleet.db.db.exec(
          "CREATE TRIGGER legacy_shape BEFORE INSERT ON verdicts BEGIN SELECT RAISE(ABORT,'legacy evidence field'); END;",
        );
      let planSends = 0,
        lost: string | undefined,
        resumed = false;
      let sol = 0,
        attempts = 0;
      const sessions: Runner = {
        start: async () => {},
        status: async () => "ready",
        cancel: async () => {},
        cleanup: async () => {},
        followUp: async (w, id, text) => {
          if (w.role === "astra") {
            assert(!text.includes(marker));
            if (JSON.parse(text.slice(3)).action === "plan") planSends++;
          }
          turns.set(id, text);
        },
        result: async (w, id) => {
          const p = JSON.parse(turns.get(id)!.slice(3));
          if (w.role === "sol") {
            if (!sol++) assert(JSON.stringify(p.reports).includes(marker));
            return {
              id: randomUUID(),
              text: JSON.stringify({
                summary: "Check boundaries",
                disagreement:
                  (review || correction) && sol === 1
                    ? "Conflicting scope"
                    : "none",
                citations: p.refs,
              }),
            };
          }
          assert.equal(w.role, "astra");
          assert.equal(w.effort, req.effort);
          if (p.action === "resolve") {
            assert(review || correction);
            return {
              id: randomUUID(),
              text: JSON.stringify({
                reference: p.reference,
                decision: "proceed",
                resolution: "Use the scoped criteria",
              }),
            };
          }
          if (
            correction &&
            p.action === "decide" &&
            p.payload.key.startsWith("accept/") &&
            attempts === 1
          ) {
            assert(!resumed);
            const receipt = randomUUID();
            separate.run(
              "INSERT INTO native_sends VALUES(?,?,?,?,?)",
              id,
              req.id,
              hash("account"),
              hash("offline"),
              Date.now(),
            );
            separate.run(
              "INSERT INTO native_usage VALUES(?,?,?)",
              id,
              receipt,
              "{}",
            );
            return { id: receipt, text: "{}" };
          }
          if (p.action === "correction") {
            assert(
              correction &&
                resumed &&
                attempts === 1 &&
                p.patch.includes("loader.mjs"),
            );
            return {
              id: randomUUID(),
              text: JSON.stringify({
                reference: p.reference,
                decision: "correct",
                instructions: "Improve the error message",
              }),
            };
          }
          if (recovery && p.action === "plan") {
            if (!lost) {
              lost = id;
              separate.run(
                "INSERT INTO native_sends VALUES(?,?,?,?,?)",
                id,
                req.id,
                hash("account"),
                hash("offline"),
                Date.now(),
              );
              throw Error("lost plan receipt");
            }
            assert.equal(id, lost);
            assert(resumed);
          }
          return {
            id: randomUUID(),
            text: JSON.stringify(
              p.action === "plan"
                ? {
                    criteria: req.criteria,
                    investigations: ["Inspect inputs", "Inspect defaults"],
                  }
                : { approve: p.payload },
            ),
          };
        },
      };
      async function flash(text: string) {
        const p = JSON.parse(text.slice(3));
        const reply = (v: object) => ({
          id: randomUUID(),
          text: JSON.stringify(v),
        });
        if (p.action === "investigate")
          return reply({
            file: "loader.mjs",
            quote: "export",
            finding: marker,
            identity: p.identity,
          });
        if (p.action === "implement") {
          const files = solution(
            profile.files,
            scenario,
            !attempts++ && !review && !correction,
          );
          if (correction && attempts === 1)
            files["loader.mjs"] = files["loader.mjs"].replace(
              "Invalid port",
              "Bad port",
            );
          if (correction && attempts === 2) {
            assert.equal(p.feedback.instructions, "Improve the error message");
            assert.equal(p.feedback.resolution, "Use the scoped criteria");
          }
          return reply({ binding: p.binding, files });
        }
        assert.equal(p.action, "assess");
        const pass = p.check ? p.check.passed : true;
        return reply({
          ...p.identity,
          evidence: review ? p.evidence[0] : p.evidence,
          outcome: pass ? "pass" : "fail",
          issues: pass ? [] : ["invalid zero"],
          next: "Review",
        });
      }
      let principals = sessions;
      if (scenario === "trivial" && process.env.NODE_ENV !== "production") {
        const site = await startServer(
          home(),
          (b) => {
            const p = packet(b);
            if (b.model === model("astra").id) {
              assert(!JSON.stringify(b).includes(marker));
              assert.equal(b.reasoning?.effort, "medium");
              if (p.action === "plan")
                return JSON.stringify({
                  criteria: req.criteria,
                  investigations: ["Inputs", "Defaults"],
                });
              assert.equal(p.action, "decide");
              return JSON.stringify({ approve: p.payload });
            }
            assert.equal(b.model, model("sol").id);
            assert.equal(p.action, "consolidate");
            if (!sol++) assert(JSON.stringify(p.reports).includes(marker));
            return JSON.stringify({
              summary: "Check boundaries",
              disagreement: "none",
              citations: p.refs,
            });
          },
          undefined,
          undefined,
          "loopback",
        );
        t.after(site.close);
        principals = new CanaryPrincipals(site, authority, req.id);
      }
      const sender = new FlashSender(
        authority,
        () => "offline",
        async (_url, init) => {
          const response = await flash(
            JSON.parse(String(init?.body)).messages[1].content,
          );
          return Response.json({
            model: "deepseek-flash",
            id: response.id,
            usage: { prompt_tokens: 12, completion_tokens: 5 },
            choices: [
              {
                finish_reason: "stop",
                message: { role: "assistant", content: response.text },
              },
            ],
          });
        },
      );
      installAuthority(authority);
      const service = new Sender(
        authority,
        async (task) => {
          if (
            !separate.one("SELECT 1 FROM provider_approval WHERE task=?", task)
          ) {
            await bindProject(
              authority,
              task,
              hash("account"),
              "offline",
              async (url, init) => {
                assert.equal(init?.method, "GET");
                return Response.json(
                  String(url).endsWith("/models")
                    ? { data: [{ id: "deepseek-flash" }] }
                    : {
                        is_available: true,
                        balance_infos: [
                          { currency: "CNY", total_balance: "1.75" },
                        ],
                      },
                );
              },
            );
          }
          assert.equal(connection(authority, task, "offline"), hash("account"));
          assert.throws(() => connection(authority, task, "other"));
          return principals;
        },
        sender,
      );
      service.restart();
      const app = new Hosted(root, fleet, desk);
      let draft: string;
      let post: ((path: string, body: object) => Promise<Response>) | undefined;
      let status = async () => desk.status();
      if (http) {
        const origin = "https://fixture.example.invalid";
        const server = serve(app, "offline", origin);
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        t.after(() => {
          server.close();
          server.closeAllConnections();
        });
        const addr = server.address();
        assert(addr && typeof addr === "object");
        const url = "http://127.0.0.1:" + addr.port + "/managed/development";
        const headers = {
          authorization:
            "Basic " + Buffer.from("opencode:offline").toString("base64"),
          origin,
          "content-type": "application/json",
          "x-managed": "development",
        };
        post = (path: string, body: object) =>
          fetch(url + "/" + path, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
          });
        assert.equal((await post("submit", req)).status, 409);
        assert.equal(
          (await post("save", { ...req, files: profile.files })).status,
          409,
        );
        const saved = await post("save", req);
        assert.equal(saved.status, 200);
        draft = (await saved.json()).draft;
        status = async () => (await fetch(url, { headers })).json();
      } else {
        assert.throws(() => desk.submit(req));
        draft = desk.save(req);
      }
      assert.equal(draft, scope(req, profile));
      assert.equal(desk.save({ ...req, id: randomUUID() }), draft);
      const staged = await status();
      assert.equal(staged.drafts.length, 1);
      assert.equal(staged.enabled, false);
      assert(!JSON.stringify(staged).includes("checks complete"));
      assert.equal(await service.next(), false);
      const plan = projectPlan(authority, draft, 2);
      assert.equal(plan.calls, projectCalls(2));
      assert.equal(plan.flashCalls, 9);
      assert.equal(staged.live.available, true);
      assert(!authority.db.one("SELECT 1 FROM allowances"));
      fleet.pause();
      if (post) {
        assert.equal((await post("run", { ...req, calls: 99 })).status, 409);
        const launched = await post("run", req);
        assert.equal(launched.status, 200);
        assert.equal((await launched.json()).id, req.id);
      } else assert.equal(desk.runLive(req), req.id);
      assert.throws(() => desk.runLive({ ...req, objective: "different" }));
      assert.equal(desk.runLive({ ...req, id: randomUUID() }), req.id);
      assert.equal((await status()).jobs[0].id, req.id);
      assert.equal(authority.db.all("SELECT 1 FROM allowances").length, 1);
      let started = Date.now(),
        previousQueue = 0,
        peak = 0,
        completed = 0;
      const sample = {
        domain: "offline" as const,
        scenario,
        base: profile.base,
        criteria: req.objective,
        checks: ["patch replay", "project tests"],
        regressions: null,
        queueMs: null,
        interventions: 0,
        inputTokens: null,
        outputTokens: null,
        subscription: null,
        actualFen: 0,
        heldFen: 0,
        peakGB: null,
      };
      for (let n = 0; n < 4000; n++) {
        await app.tick();
        await service.next();
        await wait(12);
        const job = desk.status().jobs[0];
        if ((review || correction) && job.state === "blocked" && !resumed) {
          if (job.workers.some((w) => w.gb && w.phase !== "released")) continue;
          assert(post);
          assert.equal(
            job.continuation,
            correction ? "correction" : "report",
            JSON.stringify(job),
          );
          assert.equal(job.money.calls, correction ? 5 : 4);
          assert.equal(await service.next(), false);
          fleet.db.db.exec("DROP TRIGGER legacy_shape");
          assert.equal(
            (await post("continue", { id: req.id, calls: 90 })).status,
            409,
          );
          assert.equal((await post("continue", { id: req.id })).status, 200);
          assert.equal((await post("continue", { id: req.id })).status, 409);
          resumed = true;
          continue;
        }
        if (recovery && job.state === "blocked" && !resumed) {
          assert(post);
          assert(job.recoverable, JSON.stringify(job));
          assert.equal((await status()).jobs[0].state, "blocked");
          assert.equal(await service.next(), false);
          assert.equal(
            (await post("recover-plan", { id: req.id, calls: 99 })).status,
            409,
          );
          assert.equal(
            (await post("recover-plan", { id: req.id })).status,
            200,
          );
          assert.equal(
            (await post("recover-plan", { id: req.id })).status,
            409,
          );
          resumed = true;
          continue;
        }
        peak = Math.max(peak, app.status().allocatedGB);
        const attempt = job.attempts[completed];
        if (attempt && ["passed", "failed"].includes(String(attempt.state))) {
          const finished = Date.now(),
            ok = attempt.state === "passed";
          // Cumulative worker wait, including simultaneous waits. Only count
          // a reused developer's initial admission once across corrections.
          const queue = job.workers.reduce(
            (total, w) => total + Number(w.queueMs ?? 0),
            0,
          );
          observations.push({
            ...sample,
            arm: "hybrid",
            attempt: completed + 1,
            retries: completed,
            elapsedMs: finished - started,
            queueMs: queue - previousQueue,
            peakGB: peak,
            outcome: ok ? "accepted" : "failed",
            checks: ok
              ? [...sample.checks, "independent review", "fresh test"]
              : ["patch replay"],
            models: ["Astra double", "Sol double", "Flash double"],
          });
          completed++;
          previousQueue = queue;
          started = finished;
          peak = 0;
        }
        if (
          !["queued", "running"].includes(String(job.state)) &&
          !api.pods.size
        )
          break;
      }
      const j = desk.status().jobs[0];
      assert.equal(j.state, "accepted", JSON.stringify(j));
      assert(j.usage.bound);
      if (recovery) {
        assert(resumed);
        assert.equal(planSends, 1);
        assert.equal(
          separate.one("SELECT state FROM provider_queue WHERE id=?", lost!)
            ?.state,
          "blocked",
        );
        assert.equal(
          separate.one(
            "SELECT state FROM provider_queue WHERE id=?",
            "history/" + lost,
          )?.state,
          "done",
        );
      }
      assert.equal(separate.all("SELECT 1 FROM flash_inventory").length, 1);
      assert.equal(separate.all("SELECT 1 FROM provider_approval").length, 1);
      if (review) {
        assert(resumed && planSends === 1);
        assert.equal(j.result.resolution, "Use the scoped criteria");
        assert.equal(j.money.calls, 5);
        assert.equal(j.checks.length, 1);
      }
      assert.equal(j.attempts.length, scenario === "bug" && !review ? 2 : 1);
      assert.equal(j.result.verification.revision, j.result.revision);
      const checked = [...api.seen.values()].find(
        ({ a }) => a.binding.role === "tester",
      )!.a;
      const bad = structuredClone(checked);
      bad.prompt =
        "P2:" +
        JSON.stringify({
          ...JSON.parse(checked.prompt.slice(3)),
          check: "throw Error()\n",
        });
      bad.binding.input = inputDigest(bad.prompt, bad.badReviews);
      // Even a well-formed delivery cannot replace the precommitted test.
      assert.throws(() =>
        new Session(
          home(),
          bad.binding.uid,
          bad.binding.generation,
          "tester",
        ).run(bad),
      );
      assert(!JSON.stringify(j).includes("checks complete"));
      assert(!JSON.stringify(j).includes(marker));
      assert.equal(desk.spend.status().reason, null);
      assert(desk.status().live.available);
      assert(!desk.status().drafts.length);
      assert(
        [...api.seen.values()].every((x) =>
          x.a.binding.generation.startsWith("p-"),
        ),
      );
      const recovered = await status();
      assert.equal(recovered.jobs.length, 1);
      assert.equal(recovered.jobs[0].result.patch, j.result.patch);
      assert.equal(recovered.jobs[0].result.draft, j.result.draft);
      if (post)
        assert.equal(
          (await post("run", { ...req, id: randomUUID() })).status,
          200,
        );
      assert.equal(await service.next(), false);
      assert.equal(j.money.held, 213 * (2 + 3 * attempts));
      if (correction) {
        assert(resumed && planSends === 1 && attempts === 2);
        assert.equal(j.money.calls, 8);
        assert.notEqual(j.checks[0].digest, j.checks[1].digest);
        assert.equal(j.checks[1].digest, j.result.revision);
        assert.equal(
          separate.one(
            "SELECT result FROM turns WHERE key LIKE 'decision/accept/%' ORDER BY rowid LIMIT 1",
          )?.result,
          "{}",
        );
        assert.equal(
          separate.all("SELECT 1 FROM turns WHERE key LIKE 'verify/%'").length,
          2,
        );
        assert.equal(
          separate.all("SELECT 1 FROM correction_recovery").length,
          1,
        );
      } else if (scenario === "bug" && !review)
        assert.equal(j.checks[0].passed, 0);
      assert.equal(
        j.workers.filter((w) => w.role === "developer").length,
        correction ? 2 : 1,
      );
      assert.equal(j.workers.filter((w) => w.role === "flash").length, 2);
      assert.equal(
        j.workers.filter((w) => w.role === "reviewer").length,
        attempts,
      );
      assert(
        j.result.patch.includes("loader.mjs") &&
          j.result.draft.includes(j.result.revision),
      );
      assert.equal(api.pods.size, 0);
      assert.equal(fleet.ledger.exposure(), 0);
      assert.deepEqual(new Desk(fleet).status().jobs[0], j);
      if (post) {
        const second = { ...req, id: randomUUID(), objective: "Another task" };
        assert.equal((await post("pause", {})).status, 200);
        assert.equal((await post("run", second)).status, 409);
        assert.equal((await post("resume", {})).status, 200);
        assert.equal((await post("run", second)).status, 200);
        assert.equal((await post("cancel", { id: second.id })).status, 200);
        assert(!desk.spend.active(second.id));
        assert.equal((await post("disable", {})).status, 200);
        assert.equal((await post("resume", {})).status, 409);
        assert.equal(
          (
            await post("run", {
              ...second,
              id: randomUUID(),
              objective: "Disabled",
            })
          ).status,
          409,
        );
        assert.equal(await service.next(), false);
      }
      // Single-model control arms only see scoped bytes and never receive a Control.
      for (const arm of ["astra-only", "flash-only"] as const) {
        const start = Date.now();
        const files = solution(profile.files, scenario, false),
          identity = {
            task: arm,
            attempt: arm,
            revision: digest(profile.base, files),
          };
        const packet = {
          action: "workspace" as const,
          original: profile.files,
          files,
          identity,
        };
        const change = workspace(home(), "developer", profile.base, packet);
        assert("patch" in change);
        const test = workspace(home(), "tester", profile.base, {
          ...packet,
          patch: change.patch,
          test: profile.test,
          check: profile.check,
          scenario,
        });
        assert("passed" in test && test.passed);
        assert.equal(identity.revision, j.result.revision);
        observations.push({
          ...sample,
          arm,
          attempt: 1,
          retries: 0,
          elapsedMs: Date.now() - start,
          outcome: "accepted",
          models: [arm + " double"],
        });
      }
      assert.equal(completed, attempts);
      for (const row of observations.filter((x) => x.scenario === scenario))
        t.diagnostic(JSON.stringify(row));
      if (new Set(observations.map((x) => x.scenario)).size === 3) {
        const totals = comparison(observations);
        assert(totals.every((x) => x.accepted === 3 && x.fenPerAccepted === 0));
        t.diagnostic(JSON.stringify(totals));
      }
      assert.equal(git(path, "rev-parse", "HEAD").trim(), profile.base);
      assert.equal(git(path, "status", "--porcelain"), "");
    },
  );
}

test("development migration on a disposable Phase 3 copy preserves simulated holds, cancels and fences interrupted jobs", async (t) => {
  const dir = home(),
    original = join(dir, "phase3.db"),
    copy = join(dir, "migration.db");
  const { copyFileSync, readFileSync } = await import("node:fs");
  const legacy = new Fleet(original, new Fake(), image);
  legacy.ledger.reserve("uncertain", "stub-deepseek", 2);
  legacy.db.run(
    "INSERT INTO jobs VALUES('historical','medium','normal',1,2,'cancelled')",
  );
  legacy.ledger.close();
  const before = readFileSync(original);
  copyFileSync(original, copy);
  const fleet = new Fleet(copy, new Fake(), image);
  const desk = new Desk(fleet);
  assert.equal(fleet.ledger.exposure(), 2);
  assert.equal(fleet.db.one("SELECT count(*) n FROM liability")?.n, 0);
  assert.equal(
    fleet.db.one("SELECT state FROM inference_policy")?.state,
    "paused",
  );
  for (const id of ["cancel", "interrupt"]) {
    fleet.db.run(
      "INSERT INTO development VALUES(?,?,?,'running',?,NULL)",
      id,
      id,
      JSON.stringify({ id }),
      Date.now(),
    );
    fleet.db.run(
      "INSERT INTO allowances VALUES(?,?,0)",
      id,
      JSON.stringify({ end: Date.now() + 10000 }),
    );
    fleet.db.run(
      "INSERT INTO liability VALUES(?,?,?,0,'{}','{}',75,NULL,NULL,NULL,'uncertain',NULL)",
      id,
      id,
      "2026-12",
    );
  }
  desk.close("cancel");
  fleet.ledger.close();
  const reopened = new Fleet(copy, new Fake(), image);
  t.after(() => reopened.ledger.close());
  const app = new Hosted(dir, reopened);
  await app.tick();
  const rows = app.desk.status().jobs;
  assert.deepEqual(rows.map((r) => r.state).sort(), [
    "cancelled",
    "interrupted",
  ]);
  assert(rows.every((r) => r.money.held === 75 && r.money.calls === 1));
  assert.equal(
    reopened.db.one("SELECT count(*) n FROM allowances WHERE cancelled=0")?.n,
    0,
  );
  assert.equal(reopened.leases().length, 0);
  assert.equal(reopened.ledger.exposure(), 2);
  assert.equal(app.status().jobs[0].error, "cancelled");
  assert.deepEqual(readFileSync(original), before);
});

import { canary, canaryFile, canaryObjective } from "./candidate.js";
import { CanaryPrincipals } from "./bridge.js";
import { managedDesk, Sender } from "./relay.js";
import { Store as SenderStore } from "./control.js";
import { serve } from "./hosted.js";
import { once } from "node:events";

test("hosted read-only canary fences data, survives client disconnect, and issues exactly two Flash requests", async (t) => {
  const { fleet, root, api } = await setup();
  t.after(() => fleet.ledger.close());
  const profile = canary();
  assert(!canaryFile(profile.base, profile.files));
  assert(!canaryFile(profile.base, { "guide.txt": "other content" }));
  const req = {
    id: randomUUID(),
    repo: profile.repo,
    base: profile.base,
    objective: canaryObjective,
    effort: "low" as const,
    criteria: "",
  };
  const sent: string[] = [],
    seen: string[] = [];
  const marker = "raw-" + randomUUID();
  const separate = new SenderStore(join(root, "db"));
  t.after(() => separate.db.close());
  const authority = new Spend(separate);
  const answer = (p: ReturnType<typeof packet>) => {
    if (p.action === "plan")
      return {
        criteria: "Cite both sources",
        investigations: ["Read the guide", "Read the configuration"],
      };
    if (p.action === "consolidate") {
      assert.equal(p.reports.length, 2);
      assert(p.reports.every((r: { finding: string }) => r.finding === marker));
      return {
        citations: p.refs,
        summary: "mismatch",
        disagreement: { documented: 8142, configured: 9073 },
      };
    }
    assert(p.action === "decide" && !JSON.stringify(p).includes(marker));
    return { approve: p.payload };
  };
  const replies = new Map<string, string>();
  let principals: Runner = {
    start: async () => {},
    status: async () => "ready",
    cancel: async () => {},
    cleanup: async () => {},
    followUp: async (w, id, text) => {
      seen.push(w.role);
      replies.set(id, JSON.stringify(answer(JSON.parse(text.slice(3)))));
    },
    result: async (_w, id) => ({ id: randomUUID(), text: replies.get(id)! }),
  };
  if (process.env.NODE_ENV !== "production") {
    const site = await startServer(
      home(),
      (b) => {
        const p = packet(b);
        const role = p.action === "consolidate" ? "sol" : "astra";
        assert.equal(b.model, model(role).id);
        if (role === "astra") {
          assert.equal(b.reasoning?.effort, "low");
          assert(!JSON.stringify(b).includes(marker));
        }
        seen.push(role);
        return JSON.stringify(answer(p));
      },
      undefined,
      undefined,
      "loopback",
    );
    t.after(site.close);
    principals = new CanaryPrincipals(site, authority, req.id);
  }
  const desk = managedDesk(fleet);
  const sender = new FlashSender(
    authority,
    () => "double",
    async (_url, init) => {
      const body = JSON.parse(String(init!.body)),
        msg = JSON.parse(body.messages[1].content.slice(3));
      assert.equal(msg.action, "investigate");
      assert(canaryFile(profile.base, msg.files));
      const [file] = Object.keys(msg.files);
      sent.push(file);
      const content = JSON.stringify({
        file,
        quote: msg.files[file].trim(),
        finding: marker,
        identity: msg.identity,
      });
      return Response.json({
        id: randomUUID(),
        model: "deepseek-flash",
        usage: { prompt_tokens: 15, completion_tokens: 10 },
        choices: [
          {
            finish_reason: "stop",
            message: { role: "assistant", content },
          },
        ],
      });
    },
  );
  const service = new Sender(authority, () => principals, sender);
  service.restart();
  const now = Date.now(),
    zone = "Asia/Singapore",
    end = now + 120000;
  desk.spend.provision({
    zone,
    period: month(now, zone),
    validUntil: end,
    evidence: "offline",
    isolated: true,
    currency: "CNY",
    miss: 200,
    generated: 800,
    priceUntil: end,
  });
  desk.spend.approve({
    id: req.id,
    kind: "managed",
    scope: scope(req, profile),
    effort: req.effort,
    start: now,
    end,
    calls: 8,
    fen: 426,
    approval: "offline",
  });
  const app = new Hosted(root, fleet, desk),
    origin = "https://fixture.example.invalid";
  async function client() {
    const server = serve(app, "offline", origin);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    assert(addr && typeof addr === "object");
    const url = "http://127.0.0.1:" + addr.port + "/managed/development";
    const headers = {
      authorization:
        "Basic " + Buffer.from("opencode:offline").toString("base64"),
      "content-type": "application/json",
      "x-managed": "development",
      origin,
    };
    return {
      close: () => {
        server.close();
        server.closeAllConnections();
      },
      status: async () => (await fetch(url, { headers })).json(),
      submit: (body: object) =>
        fetch(url + "/submit", {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        }),
    };
  }
  const first = await client();
  t.after(first.close);
  const available = await first.status();
  assert.equal(available.enabled, true);
  assert.deepEqual(available.profiles[0].windows, [
    { effort: "low", expires: end, calls: 8, fen: 426 },
  ]);
  assert.equal((await first.submit({ ...req, effort: "high" })).status, 409);
  const policy = String(
    fleet.db.one("SELECT policy FROM allowances WHERE id=?", req.id)!.policy,
  );
  for (const change of [
    { scope: "unrelated" },
    { effort: "high" },
    { end: now },
    { start: end },
  ]) {
    fleet.db.run(
      "UPDATE allowances SET policy=? WHERE id=?",
      JSON.stringify({ ...JSON.parse(policy), ...change }),
      req.id,
    );
    const denied = await first.status();
    assert.equal(denied.enabled, false);
    assert.deepEqual(denied.profiles[0].windows, []);
    assert.equal((await first.submit(req)).status, 409);
  }
  fleet.db.run("UPDATE allowances SET policy=? WHERE id=?", policy, req.id);
  assert.equal(
    (await first.submit({ ...req, criteria: "edit files" })).status,
    409,
  );
  assert.equal((await first.submit(req)).status, 200);
  assert.equal((await first.status()).enabled, false);
  first.close();
  for (let n = 0; n < 3000; n++) {
    await app.tick();
    await service.next();
    await wait(12);
    if (desk.status().jobs[0].state !== "running" && !api.pods.size) break;
  }
  const second = await client();
  t.after(second.close);
  assert.equal((await second.submit({ ...req, id: randomUUID() })).status, 200);
  const status = await second.status();
  assert.equal(status.jobs.length, 1);
  const [job] = status.jobs;
  assert.equal(job.state, "inspected");
  assert.equal(job.usage.bound, false);
  assert.deepEqual(job.usage.subscription, []);
  assert.deepEqual(job.usage.flash, {
    model: "deepseek/deepseek-flash",
    releases: 2,
    observed: 2,
    input: 30,
    output: 20,
  });
  assert(job.elapsedMs > 0 && job.peakGB > 0 && job.peakGB <= 20);
  assert(
    job.workers.some(
      (w: { queueMs: number | null }) => w.queueMs !== null && w.queueMs >= 0,
    ),
  );
  assert.equal(
    separate.all("SELECT 1 FROM provider_queue WHERE state='done'").length,
    10,
  );
  assert.equal(await service.next(), false);
  if (process.env.NODE_ENV !== "production") {
    const receipts = fleet.db.all(
      "SELECT * FROM canary_wire WHERE task=?",
      req.id,
    );
    assert.equal(receipts.length, 6);
    assert(
      receipts.every(
        (r) => r.route === "loopback" && r.wire && r.reply && r.tokens,
      ),
    );
  }
  assert.deepEqual(sent, Object.keys(profile.files));
  assert.deepEqual(seen, ["astra", "astra", "astra", "astra", "sol", "astra"]);
  assert.deepEqual(job.attempts, []);
  assert(!job.result.patch);
  assert.equal(job.result.brief.citations.length, 2);
  assert.deepEqual(job.result.brief.disagreement, {
    documented: 8142,
    configured: 9073,
  });
  assert(!JSON.stringify(job).includes(marker));
  assert.equal(api.sessions.size, 2);
  assert.equal(api.pods.size, 0);
  assert.deepEqual(job.money, { calls: 2, actual: 0, held: 426 });
  assert.equal(fleet.ledger.exposure(), 0);
});
import { createHmac } from "node:crypto";
import { investigate, provision } from "./investigation.js";
import { models } from "./server.js";
test("native signed exploration uses two isolated searches, stops on rejection and never asks Astra", async (t) => {
  const { app, fleet, api } = await setup(),
    db = fleet.db,
    spend = app.desk.spend;
  t.after(() => fleet.ledger.close());
  const fixture = provision(db);
  const plan = {
    project: fixture.project,
    base: fixture.base,
    session: "ses_abc",
    message: "msg_123",
    primary: models.sol,
    variant: "default",
    call: "c1",
    questions: ["Which fallback is used?", "Where is the listener?"],
  };
  const sign = () =>
    createHmac("sha256", fixture.secret)
      .update(JSON.stringify(plan))
      .digest("hex");
  let count = 0;
  const sender = new Sender(
    spend,
    () => {
      throw Error("unexpected principal");
    },
    {
      managed: async () => {
        throw Error("unexpected legacy request");
      },
    },
    {
      async turn(binding, prompt) {
        count++;
        assert.equal(binding.role, "flash");
        const p = JSON.parse(prompt);
        const listen = p.question === plan.questions[1];
        if (!p.context)
          return {
            id: randomUUID(),
            text: JSON.stringify({ search: listen ? "listen" : "fallback" }),
          };
        assert(p.matches.length > 0);
        assert(
          p.context.includes(
            listen
              ? "main.mjs:3 createServer().listen(port(process.env.PORT));"
              : "config.mjs:2 " + fixture.files["config.mjs"].split("\n")[1],
          ),
        );
        return {
          id: randomUUID(),
          text: JSON.stringify({
            finding: p.matches[0],
            citations: [listen ? "main.mjs:3" : "config.mjs:2"],
          }),
        };
      },
    },
  );
  const run = async () => {
    let settled = false;
    const request = investigate(
      fleet,
      spend,
      plan,
      sign(),
      AbortSignal.timeout(10000),
    ).finally(() => {
      settled = true;
    });
    void request.catch(() => {});
    while (!settled) {
      await app.tick();
      await sender.next();
      await wait(10);
    }
    await app.tick();
    await app.tick();
    return request;
  };
  await assert.rejects(
    investigate(
      fleet,
      spend,
      { ...plan, session: "ses_foreign" },
      sign(),
      AbortSignal.timeout(1000),
    ),
  );
  const result = JSON.parse((await run()).result);
  assert.equal(result.reports.length, 2);
  assert.equal(count, 4);
  assert.equal(api.sessions.size, 2);
  assert.equal(api.seen.size, 6);
  assert.equal(api.pods.size, 0);
  assert.equal(app.status().allocatedGB, 0);
  await assert.rejects(run());
  plan.primary = models.astra;
  plan.message = "msg_124";
  api.create = async () => {
    throw Error("Kubernetes POST 403");
  };
  await assert.rejects(run());
  assert.equal(count, 4);
  assert.equal(app.status().allocatedGB, 0);
});
import { enableWorkspace, nativeServer } from "./investigation.js";
import { digest as contentDigest, snapshot } from "./snapshot.js";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

import { generation as searchGeneration } from "./explorer.js";

test("explorer and controller agree on the last citable line for LF and CRLF files", async () => {
  for (const eol of ["\n", "\r\n"]) {
    const tree = {
      repository: "audit",
      revision: "b".repeat(40),
      dirty: false,
      omitted: 0,
      files: {
        "src/a.ts": ["// header", "", "export const value = 7;", "  ", ""].join(
          eol,
        ),
        "src/b.ts": "export const other = 2;" + eol,
      },
    };
    const input = { tree, question: "Which values are exported?" };
    const owner = {
      task: randomUUID(),
      session: randomUUID(),
      grant: randomUUID(),
    };
    const generation = searchGeneration(owner, input);
    const expires = Date.now() + 30000;
    const uid = randomUUID();
    const worker = new Session(home(), uid, generation, "flash");
    const step = (sequence: number, answer?: object): Assignment => {
      const prompt =
        "P2:" +
        JSON.stringify({
          action: "search",
          input,
          answer: JSON.stringify(answer),
        });
      return {
        prompt,
        badReviews: 0,
        binding: {
          ...owner,
          version: 1,
          uid,
          generation,
          role: "flash",
          gb: 2,
          base: contentDigest(tree),
          sequence,
          dispatch: randomUUID(),
          attempt: "",
          input: inputDigest(prompt, 0),
          expires,
        },
      };
    };
    await worker.run(step(1));
    const search = step(2, { search: ["export"] });
    const result = await worker.run(search);
    verifyReceipt(search, result);
    const context: string[] = JSON.parse(JSON.parse(result.text).ask).context;
    const citations = context.map((line) => line.split(" ")[0]);
    assert(
      citations.includes("src/a.ts:3") && citations.includes("src/b.ts:1"),
    );
    const final = step(3, { finding: "7 and 2", citations });
    const receipt = await worker.run(final);
    verifyReceipt(final, receipt);
    for (const ref of ["src/a.ts:4", "src/a.ts:5", "src/b.ts:2"]) {
      assert(!citations.includes(ref));
      const report = { finding: "unsupported", citations: [ref] };
      const forged = step(3, report);
      const text = JSON.stringify({ report });
      assert.throws(() =>
        verifyReceipt(forged, {
          ...receipt,
          binding: forged.binding,
          text,
          output: hash(text),
        }),
      );
    }
  }
});

test("native workspace binds repeated turns to committed blobs and follows imports within the Flash limit", async (t) => {
  const { app, fleet, api } = await setup(),
    db = fleet.db,
    spend = app.desk.spend;
  t.after(() => fleet.ledger.close());
  const root = home(),
    dir = join(root, "Calendar rules"),
    salt = randomUUID();
  mkdirSync(join(dir, "src", "lib"), { recursive: true });
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "core.autocrlf=false",
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        ...args,
      ],
      { cwd: dir },
    );
  git("init", "-q");
  for (const [name, source] of Object.entries({
    "index.js":
      "import {holiday} from './src/events.js';\nconsole.log(holiday());",
    "src/events.js":
      "import {label} from './lib/day name.js';\nexport function holiday(){return label}",
    "src/lib/day name.js": 'export const label="' + salt + '";',
    "manual.md": "this is filler.\n".repeat(900),
    ".env": "PRIVATE",
    "keys.json": '{"password":"PRIVATE"}',
    "secret.js": "PRIVATE",
  }))
    writeFileSync(join(dir, name), source);
  git("add", ".");
  git("commit", "-qm", "one");
  writeFileSync(join(dir, "index.js"), "dirty");
  const tree = snapshot(root, dir);
  assert(
    tree.dirty &&
      tree.omitted === 3 &&
      JSON.stringify(tree.files).length > 8192,
  );
  assert(!/PRIVATE|dirty/.test(JSON.stringify(tree.files)));
  assert.throws(() => snapshot(root, join(dir, "src")));
  assert.throws(() =>
    contentDigest({ ...tree, files: { "../escape.js": "x" } }),
  );
  const { workspace, secret } = enableWorkspace(db);
  const plan = {
    workspace,
    issued: Date.now(),
    project: tree.repository,
    tree,
    base: contentDigest(tree),
    session: "ses_a",
    primary: "openai/another-model",
    variant: "medium",
    message: "msg_a",
    call: "first",
    questions: ["Where is the entry point?", "What is the returned string?"],
  };
  let calls = 0;
  const sender = new Sender(
    spend,
    () => {
      throw Error("unexpected principal");
    },
    {
      async managed() {
        throw Error("unexpected legacy call");
      },
    },
    {
      async turn(_, raw) {
        calls++;
        const p = JSON.parse(raw);
        assert(!raw.includes("PRIVATE"));
        if (p.context) assert(p.context.some((l: string) => l.includes(salt)));
        return {
          id: randomUUID(),
          text: JSON.stringify(
            p.context
              ? { finding: salt, citations: ["src/lib/day name.js:1"] }
              : { search: ["index.js"] },
          ),
        };
      },
    },
  );
  const start = (signal = AbortSignal.timeout(10000)) =>
    investigate(
      fleet,
      spend,
      plan,
      createHmac("sha256", secret).update(JSON.stringify(plan)).digest("hex"),
      signal,
    );
  const run = async () => {
    let done = false;
    const pending = start().finally(() => {
      done = true;
    });
    void pending.catch(() => {});
    while (!done) {
      await app.tick();
      await sender.next();
      await wait(10);
    }
    await app.tick();
    await app.tick();
    return JSON.parse((await pending).result);
  };
  fleet.pause();
  await assert.rejects(start());
  assert(!fleet.enabled);
  db.run("UPDATE switch SET enabled=1");
  spend.stop("suspended");
  await assert.rejects(start());
  db.run("UPDATE inference_policy SET state='paused'");
  const first = await run();
  assert.equal(first.revision, tree.revision);
  assert.equal(first.reports[0].report.finding, salt);
  plan.call = "changed";
  await assert.rejects(start());
  plan.message = "msg_b";
  plan.questions = [
    "Where are holidays printed?",
    "What supplies the calendar label?",
  ];
  const second = await run();
  assert.notEqual(first.task, second.task);
  assert.equal(calls, 8);
  assert.equal(
    new Set([...first.reports, ...second.reports].map((r) => r.uid)).size,
    4,
  );
  git("add", ".");
  git("commit", "-qm", "two");
  const next = snapshot(root, dir);
  assert.notEqual(next.revision, tree.revision);
  assert.notEqual(contentDigest(next), plan.base);
  plan.message = "msg_c";
  const abort = new AbortController();
  const pending = start(abort.signal);
  await app.tick();
  abort.abort();
  await assert.rejects(pending);
  await app.tick();
  await app.tick();
  await assert.rejects(start());
  plan.message = "msg_d";
  const restart = start();
  nativeServer(fleet, spend).close();
  await assert.rejects(restart);
  await assert.rejects(start());
  await app.tick();
  assert.equal(api.pods.size, 0);
  assert.equal(app.status().allocatedGB, 0);
  assert.equal(calls, 8);
  spend.stop("disabled");
  plan.message = "msg_e";
  await assert.rejects(start());
  assert.equal(db.one("SELECT state FROM inference_policy")!.state, "disabled");
});
