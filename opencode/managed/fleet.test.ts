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
