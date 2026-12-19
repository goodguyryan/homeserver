import assert from "node:assert/strict";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { join } from "node:path";
import { Ledger, routeFor, gatewayRoute, type Route } from "./budget.js";
import { home, startServer, model } from "./server.js";
import { provider } from "./script.js";
import { fixture } from "./routing.js";
import { manage } from "./workflow.js";
const deep = "stub-deepseek";
test("two independent connections race for the last yuan", async () => {
  const file = join(home(), "race.db");
  const l = new Ledger(file);
  l.reserve("prior", deep, 9900);
  l.settle("prior", 9900);
  const barrier = new SharedArrayBuffer(4);
  const race = (id: string) =>
    new Promise<boolean>((ok, fail) => {
      const worker = new Worker(
        `
 const {workerData:{file,id,barrier,url},parentPort}=require("node:worker_threads")
 import(url).then(({Ledger})=>{
 const l=new Ledger(file)
 const n=new Int32Array(barrier)
 if(Atomics.add(n,0,1)===0)Atomics.wait(n,0,1,5000)
 else Atomics.notify(n,0)
 try{l.reserve(id,"stub-deepseek",75);parentPort.postMessage(true)}
 catch(e){if(!e.message.includes("exhausted"))throw e;parentPort.postMessage(false)}
 finally{l.close()}
 })
 `,
        {
          eval: true,
          workerData: {
            file,
            id,
            barrier,
            url: new URL("./budget.js", import.meta.url).href,
          },
        },
      );
      worker.on("message", ok);
      worker.on("error", fail);
    });
  assert.deepEqual((await Promise.all([race("a"), race("b")])).sort(), [
    false,
    true,
  ]);
  assert.equal(l.exposure(), 9975);
  l.close();
});
test("failures, month rollover, unused release and unknown usage", () => {
  const path = join(home(), "month.db");
  let date = new Date("2026-12-31T23:59:59Z");
  const open = () => new Ledger(path, 100, () => date);
  let l = open();
  l.reserve("failed", deep, 25);
  l.settle("failed", 10);
  l.settle("failed", 10);
  assert.throws(() => l.settle("failed", 0));
  assert.throws(() => l.reserve("failed", deep, 25));
  l.reserve("interrupted", deep, 90);
  assert.equal(l.exposure(), 100);
  l.close();
  date = new Date("2027-01-01T00:00:00Z");
  l = open();
  assert.equal(l.exposure(), 90);
  assert.throws(() => l.reserve("retry", deep, 11));
  l.settle("interrupted", 0);
  assert.equal(l.exposure(), 0);
  assert.throws(() => l.reserve("no", "paid-openai" as Route, 1));
  assert.throws(() => routeFor("gpt-unknown"));
  assert.throws(() => l.reserve("unknown", deep, NaN));
  l.reserve("subscription", "stub-subscription", 0);
  l.unknown();
  l.close();
  l = open();
  assert.throws(() => l.reserve("blocked", deep, 1));
  l.close();
});
test("endpoint budget stops the managed task before paid script execution", async (t) => {
  const root = home();
  let paid = 0;
  const site = await startServer(
    root,
    (b) => {
      if (b.model === "deepseek-flash") paid++;
      return provider()(b);
    },
    1,
  );
  t.after(site.close);
  fixture(site.managed.directory);
  await assert.rejects(manage(root, site, "Set config port to 8200"));
  assert.equal(paid, 0);
  assert(site.requests.some((b) => b.model === "deepseek-flash"));
  assert.equal(site.ledger.exposure(), 0);
});
test("provider paths cannot substitute a paid route and new servers share exposure", async () => {
  assert.throws(() =>
    gatewayRoute("/deepseek/v1/chat/completions", "gpt-6.3-astra"),
  );
  assert.throws(() => gatewayRoute("/v1/responses", "gpt-6.3-astra"));
  assert.throws(() =>
    gatewayRoute("/subscription/v1/responses", "deepseek-flash"),
  );
  const ledger = join(home(), "shared.db");
  let executed = 0;
  for (let i = 0; i < 2; i++) {
    const site = await startServer(
      home(),
      () => {
        executed++;
        return "ok";
      },
      2,
      ledger,
    );
    try {
      const session = await site.api.session.create({
        agent: "flash",
        model: model("flash"),
        location: site.managed,
        title: "budget",
      });
      const q = { sessionID: session.id };
      await site.api.session.prompt({ ...q, text: "test" });
      await site.api.experimental.session.wait(q, {
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(site.ledger.exposure(), 1);
      assert.equal(executed, 1);
      assert.equal(
        (await site.api.session.get(q)).outcome,
        i ? "failed" : "succeeded",
      );
    } finally {
      site.close();
    }
  }
});
