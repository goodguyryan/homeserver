import test from "node:test";
import assert from "node:assert/strict";
import {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} from "node:worker_threads";
import { join } from "node:path";
import {
  Spend,
  month,
  upperFen,
  flashRoute,
  type Funding,
  type Allowance,
  type Intent,
} from "./spend.js";
import { Store } from "./control.js";
import { home, models } from "./server.js";
const start = Date.parse("2026-12-31T15:59:30Z"),
  end = start + 60000;
const f: Funding = {
  zone: "Asia/Singapore",
  period: "2026-12",
  externalFen: 9900,
  validUntil: end,
  evidence: "offline",
  isolated: true,
  currency: "CNY",
  miss: 200,
  generated: 800,
  priceUntil: end,
};
const a: Allowance = {
  id: "run",
  kind: "managed",
  scope: "a".repeat(64),
  effort: "high",
  start,
  end,
  calls: 2,
  fen: 100,
  approval: "offline",
};
const i: Intent = {
  id: "m",
  run: a.id,
  scope: a.scope,
  role: "developer",
  effort: a.effort,
  session: "dev",
  grant: "g",
  candidate: "v",
  payload: "b".repeat(64),
};
const route = {
  model: models.flash,
  transport: flashRoute,
  method: "key",
  entitled: true,
  fallback: false,
};
class Double extends Spend {
  protected maximum() {
    return 75;
  }
}
if (!isMainThread) {
  const s = new Double(new Store(workerData.path), () => start);
  const barrier = new Int32Array(workerData.barrier);
  if (Atomics.add(barrier, 0, 1) === 0) Atomics.wait(barrier, 0, 1, 5000);
  else Atomics.notify(barrier, 0);
  try {
    await s.dispatch(
      { ...i, id: workerData.run, run: workerData.run },
      route,
      async () => parentPort!.postMessage("sent"),
    );
  } catch (e) {
    assert.match(String(e), /limit/);
    parentPort!.postMessage("denied");
  }
  s.db.db.close();
} else {
  test("100 fen left, two concurrent 75 fen requests across managed and benchmark", async (t) => {
    const path = join(home(), "gate.db"),
      s = new Double(new Store(path), () => start);
    t.after(() => s.db.db.close());
    s.provision(f);
    s.approve(a);
    s.approve({ ...a, kind: "benchmark", id: "bench" });
    const barrier = new SharedArrayBuffer(4);
    const results = await Promise.all(
      ["run", "bench"].map(
        (run) =>
          new Promise((resolve, reject) => {
            const w = new Worker(new URL(import.meta.url), {
              workerData: { path, run, barrier },
            });
            w.once("message", resolve).once("error", reject);
          }),
      ),
    );
    assert.deepEqual(results.sort(), ["denied", "sent"]);
    assert.deepEqual(s.status(), {
      period: "2026-12",
      actual: 0,
      held: 75,
      headroom: 25,
      reason: "Insufficient headroom",
    });
  });
  test("round up, reject unknown funding, drift, helpers, unverified transports and expired prices", (t) => {
    let now = start,
      sends = 0;
    const s = new Spend(new Store(":memory:"), () => now);
    t.after(() => s.db.db.close());
    assert.equal(upperFen(1, 0, 1, 1), 1);
    assert.equal(upperFen(1048576, 4096, 200, 800), 213);
    assert.throws(() => upperFen(-1, 1, 1, 1));
    const send = async () => ++sends;
    s.approve({ ...a, fen: 500 });
    assert.throws(() => s.dispatch(i, route, send));
    for (const bad of [
      { miss: NaN },
      { externalFen: undefined },
      { isolated: false },
      { priceUntil: start },
    ])
      assert.throws(() => s.provision({ ...f, ...bad } as Funding));
    s.provision({ ...f, externalFen: 0, priceUntil: start + 100 });
    for (const drift of [
      {},
      { entitled: false },
      { fallback: true },
      { transport: "other" },
      { model: models.sol },
      { method: "key" },
    ])
      assert.throws(() =>
        s.dispatch(
          { ...i, role: "astra" },
          {
            model: models.astra,
            transport: "opencode-chatgpt",
            method: "oauth",
            entitled: true,
            fallback: false,
            ...drift,
          },
          send,
        ),
      );
    for (const role of ["compaction", "title", "summary", "pro"])
      assert.throws(() => s.dispatch({ ...i, role } as Intent, route, send));
    assert.throws(() => s.dispatch({ ...i, effort: "low" }, route, send));
    now += 101;
    assert.equal(s.status().reason, "Pricing expired");
    assert(!s.active(a.id));
    assert.throws(() => s.dispatch(i, route, send));
    assert.equal(sends, 0);
  });
  test("uncertain hold survives interruption and rollover, late settlement is idempotent", async (t) => {
    const path = join(home(), "ledger.db");
    let now = start,
      s = new Double(new Store(path), () => now);
    s.approve(a);
    s.provision(f);
    await assert.rejects(
      s.dispatch(i, route, async () => {
        throw Error("timeout");
      }),
    );
    s.db.db.close();
    s = new Double(new Store(path), () => now);
    t.after(() => s.db.db.close());
    const send = async () => true;
    assert.throws(() => s.dispatch(i, route, send));
    now += 31000;
    assert.equal(s.status().headroom, null);
    assert.equal(s.status().held, 75);
    assert.equal(month(now, f.zone), "2027-01");
    assert.throws(() => s.dispatch({ ...i, id: "new" }, route, send));
    s.stop("paused");
    s.provision({ ...f, period: "2027-01" });
    s.approve({ ...a, id: "second" });
    assert.throws(() =>
      s.dispatch({ ...i, id: "new", run: "second" }, route, send),
    );
    s.cancel(a.id);
    s.settle(i.id, 12, "receipt");
    s.settle(i.id, 12, "receipt");
    assert.equal(s.status().headroom, 88);
    const usage = { input: 21, output: 4, providerID: "late" };
    s.observe(i.id, usage);
    s.observe(i.id, usage);
    assert.equal(
      s.db.one("SELECT outcome FROM liability WHERE id=?", i.id)?.outcome,
      "settled",
    );
    assert.throws(() => s.observe(i.id, { ...usage, output: 5 }));
    assert.deepEqual(s.totals(a.id), { calls: 1, actual: 12, held: 0 });
    assert.throws(() => s.dispatch({ ...i, id: "new" }, route, send));
    await s.dispatch({ ...i, id: "new", run: "second" }, route, send);
    assert.throws(() => s.settle(i.id, 13, "receipt"));
    assert.throws(() => s.provision(f));
  });
  test("independent run budget, call ceiling, pause, deadline and emergency stop", async (t) => {
    let now = start;
    const s = new Double(new Store(":memory:"), () => now);
    t.after(() => s.db.db.close());
    s.provision({ ...f, externalFen: 0 });
    s.approve(a);
    const send = async () => true;
    await s.dispatch(i, route, send);
    const next = { ...i, id: "next" };
    assert.throws(() => s.dispatch(next, route, send));
    s.settle(i.id, 0, "no charge");
    assert.throws(() => s.dispatch(i, route, send));
    s.stop("paused");
    assert.throws(() => s.dispatch(next, route, send));
    s.provision({ ...f, externalFen: 0 });
    await s.dispatch(next, route, send);
    s.settle("next", 0, "free");
    assert.throws(() => s.dispatch({ ...i, id: "third" }, route, send));
    s.approve({ ...a, id: "short", end: start + 10 });
    now += 11;
    assert.throws(() =>
      s.dispatch({ ...i, id: "late", run: "short" }, route, send),
    );
    s.stop("disabled");
    s.stop("paused");
    assert.throws(() => s.provision(f));
  });
}
