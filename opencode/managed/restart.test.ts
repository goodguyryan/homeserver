import test from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { join } from "node:path";
import { once } from "node:events";
import { OpenCode } from "@opencode/client";
import { Store } from "./control.js";
import { env, home, startServer } from "./server.js";
import { provider, packet } from "./script.js";
import { fixture } from "./routing.js";
import { manage } from "./workflow.js";
import { Local, type Site } from "./runner.js";

const request = "Set config port to 8210";
if (process.send) {
  process.once(
    "message",
    async ({
      root,
      connection,
      managed,
      crash,
    }: {
      root: string;
      connection: Site["connection"];
      managed: Site["managed"];
      crash: boolean;
    }) => {
      const endpoint = { api: OpenCode.make(connection), managed };
      const runner = new Local(endpoint);
      const send = runner.followUp.bind(runner);
      runner.followUp = async (w, id, text) => {
        await send(w, id, text);
        if (crash && w.role === "developer") process.exit(77);
      };
      const result = await manage(root, endpoint, request, "high", runner);
      assert.equal(result.state, "accepted");
      process.disconnect();
    },
  );
} else
  test("process exit after edit dispatch, persisted grant, same attempt on replay", async (t) => {
    const root = home();
    const site = await startServer(root, provider());
    t.after(site.close);
    fixture(site.managed.directory);
    const run = async (crash: boolean) => {
      const child = fork(new URL(import.meta.url), [], {
        env: env(root),
        execArgv: [],
      });
      child.send({
        root,
        connection: site.connection,
        managed: site.managed,
        crash,
      });
      const [code] = await once(child, "exit");
      assert.equal(code, crash ? 77 : 0);
    };
    const state = () => {
      const s = new Store(join(root, "tasks.db"));
      try {
        return {
          workers: s.all("SELECT id FROM workers"),
          attempts: s.all("SELECT id FROM attempts"),
          pending: s.all("SELECT message FROM turns WHERE state='uncertain'"),
        };
      } finally {
        s.db.close();
      }
    };
    await run(true);
    const before = state();
    assert.equal(before.pending.length, 1);
    await run(false);
    assert.deepEqual(state(), { ...before, pending: [] });
    assert.equal(before.attempts.length, 1);
    assert.equal(
      site.requests.filter((b) => packet(b).action === "edit").length,
      1,
    );
  });
