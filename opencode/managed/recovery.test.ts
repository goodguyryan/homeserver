import test from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { join } from "node:path";
import { env, home } from "./server.js";
import { Fleet } from "./fleet.js";
import { Hosted } from "./hosted.js";
import { fixture, greeting } from "./fixture.js";
import { template, type Pod, type Cluster } from "./kube.js";
import { Session } from "./contract.js";
import { randomUUID } from "node:crypto";
const image =
  "ghcr.io/goodguyryan/homeserver-opencode@sha256:" + "f".repeat(64);

function start(root: string, crash = "") {
  const file = join(root, "pods.json");
  const pods: Pod[] = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : [];
  const persist = () => writeFileSync(file, JSON.stringify(pods));
  const api: Cluster = {
    async list() {
      return pods.slice();
    },
    async create(l) {
      assert(!pods.some((p) => p.metadata.name === l.name));
      const t = template(l, image);
      pods.push({
        ...t,
        metadata: { ...t.metadata, uid: randomUUID() },
        status: { phase: "Running", podIP: "127.0.0.1" },
      });
      persist();
      if (crash === "created") process.exit(77);
    },
    async remove(l) {
      const i = pods.findIndex((p) => p.metadata.uid === l.uid);
      assert(i >= 0);
      pods.splice(i, 1);
      persist();
    },
    async deliver(p, a) {
      const marker = join(root, a.binding.dispatch);
      writeFileSync(marker, "one effect", { flag: "wx" });
      return new Session(
        home(),
        p.metadata.uid,
        a.binding.generation,
        a.binding.role,
      ).run(a);
    },
  };
  const fleet = new Fleet(join(root, "tasks.db"), api, image);
  if (crash === "reserved") {
    const admit = fleet.admit.bind(fleet);
    fleet.admit = () => {
      const id = admit();
      if (id) process.exit(77);
      return id;
    };
  }
  if (crash === "received") {
    const save = fleet.receipt.bind(fleet);
    fleet.receipt = (a, r) => {
      save(a, r);
      process.exit(77);
    };
  }
  return new Hosted(root, fleet);
}
if (process.send) {
  process.once(
    "message",
    async ({ root, crash }: { root: string; crash: string }) => {
      const app = start(root, crash);
      await app.tick();
      app.fleet.db.run("UPDATE switch SET enabled=1");
      app.submit(greeting, "medium", "normal");
      for (let i = 0; i < 250; i++) {
        await app.tick();
        await wait(15);
      }
      process.exit(2);
    },
  );
} else
  for (const crash of ["reserved", "created", "received"]) {
    test("durable coordinator exit at " + crash, async () => {
      const root = home();
      fixture(root);
      const child = fork(new URL(import.meta.url), [], {
        env: env(root),
        execArgv: [],
      });
      child.send({ root, crash });
      assert.equal((await once(child, "exit"))[0], 77);
      const app = start(root),
        f = app.fleet;
      const leases = f.leases();
      assert(leases.length > 0);
      assert(!f.ready);
      assert.equal(f.admit(), undefined);
      for (let i = 0; i < 400; i++) {
        await app.tick();
        if (app.status().jobs[0].finished && app.status().allocatedGB === 0)
          break;
        await wait(15);
      }
      assert.equal(app.status().jobs[0].state, "accepted");
      assert.equal(f.leases().length, 5);
      assert.equal(app.status().allocatedGB, 0);
      assert.equal(f.ledger.exposure(), 5);
      assert.equal(f.db.all("SELECT * FROM attempts").length, 1);
      assert.equal(f.db.all("SELECT * FROM workers").length, 7);
      for (const l of leases)
        assert.equal(f.lease(l.session)?.generation, l.generation);
      f.ledger.close();
    });
  }
