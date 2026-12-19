// After npm run build in managed. No cluster or live provider involved.
import test from "node:test";
import assert from "node:assert/strict";
import {
  Worker,
  isMainThread,
  workerData,
  parentPort,
} from "node:worker_threads";
import { join } from "node:path";
import { Fleet } from "../managed/dist/fleet.js";
import { home } from "../managed/dist/server.js";
import { hash } from "../managed/dist/project.js";
import { Control, grant, uid } from "../managed/dist/control.js";

const fake = {
  async list() {
    return [];
  },
};
if (!isMainThread) {
  const f = new Fleet(workerData.file, fake, "unused");
  const gate = new Int32Array(workerData.gate);
  // Both SQLite clients have observed the same empty API snapshot.
  f.ready = true;
  if (Atomics.add(gate, 0, 1) === 0) Atomics.wait(gate, 0, 1, 5000);
  else Atomics.notify(gate, 0);
  parentPort.postMessage(f.admit() ?? null);
  f.ledger.close();
} else {
  test("two SQLite clients race for the last 2G across six tasks", async (t) => {
    const file = join(home(), "pool.db");
    const f = new Fleet(file, fake, "unused");
    t.after(() => f.ledger.close());
    await f.reconcile();
    f.db.run("UPDATE switch SET enabled=1");
    for (let task = 0; task < 6; task++) {
      const c = new Control(
        f.db,
        f.runner(),
        "task-" + task,
        "base",
        "fixture",
      );
      await c.bootstrap();
      for (let index = 0; index < 2; index++) {
        const text = "Hello";
        const w = await c.authorise(
          "explorer" + index,
          grant("flash", "blob:" + hash(text)),
        );
        const message = uid("msg");
        f.db.run(
          "INSERT INTO turns VALUES(?,?,?,?,?,NULL,NULL,'uncertain')",
          c.task,
          "explore/" + index,
          w.id,
          message,
          "P2:" + JSON.stringify({ action: "inspect", text }),
        );
        f.enqueue(w.id, message, 1, false);
      }
    }
    const count = () =>
      f.leases("phase='reserved'").reduce((n, r) => n + r.gb, 0);
    for (let i = 1; i <= 9; i++) {
      assert(f.admit());
      assert.equal(count(), i * 2);
    }
    const gate = new SharedArrayBuffer(4);
    const race = () =>
      new Promise((resolve, reject) => {
        const client = new Worker(new URL(import.meta.url), {
          workerData: { file, gate },
        });
        client.once("message", resolve);
        client.once("error", reject);
      });
    const ids = await Promise.all([race(), race()]);
    assert.equal(ids.filter(Boolean).length, 1);
    assert.equal(count(), 20);
    assert.equal(f.leases("phase='queued'").length, 2);
    assert.equal(f.db.all("SELECT * FROM deliveries").length, 10);
    assert.equal(f.ledger.exposure(), 20);
    const first = f.leases("phase='reserved'")[0];
    f.stop(first.task, "cancelled");
    const after = count();
    f.stop(first.task, "cancelled");
    assert.equal(count(), after);
    assert.equal(after, 16);
    assert(f.admit());
    assert.equal(count(), 18);
    assert(f.admit());
    assert.equal(count(), 20);
    assert(!f.admit());
  });
}
