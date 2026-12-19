import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fixture, greeting } from "./fixture.js";
import { operate, scripted } from "./operation.js";
import { home } from "./server.js";
import { repository } from "./repository.js";
import { manage } from "./workflow.js";
import { exportCandidate } from "./entry.js";
import { Store } from "./control.js";
import type { Runner } from "./runner.js";
test("Hello vertical slice: separate developer and tester match local export on dirty input", async () => {
  const repo = fixture(home()),
    file = join(repo, "greet.mjs");
  writeFileSync(file, "dirty");
  const execute = async (pods: boolean) => {
    const root = home(),
      dev = home(),
      tester = home();
    const work = repository(root, repo, ["greet.mjs"], greeting);
    if (pods)
      work.apply = work.check = () => {
        throw Error("controller fallback");
      };
    const prompts = new Map<string, string>();
    const runner: Runner = {
      pods,
      async start() {},
      async status() {
        return "ready";
      },
      async cancel() {},
      async cleanup() {},
      async followUp(_, id, text) {
        prompts.set(id, text);
      },
      async result(w, id) {
        const prompt = prompts.get(id)!;
        return {
          id,
          text:
            pods && ["developer", "tester"].includes(w.role)
              ? await operate(
                  w.role === "developer" ? dev : tester,
                  w.role,
                  work.revision,
                  prompt,
                )
              : await scripted(w.role, prompt),
        };
      },
    };
    const r = await manage(root, undefined, greeting, "medium", runner, work);
    assert(r.state === "accepted");
    if (pods) {
      assert(!existsSync(join(root, "work-dev0")));
      assert.match(readFileSync(join(dev, "greet.mjs"), "utf8"), /Welcome/);
    }
    exportCandidate(root, r.digest, join(root, "out"));
    const db = new Store(join(root, "tasks.db"));
    try {
      return {
        digest: r.digest,
        diff: r.diff,
        attempts: db.all("select number,state from attempts"),
        verdicts: db.all(
          "select role,json_extract(result,'$.outcome') as outcome from verdicts",
        ),
      };
    } finally {
      db.db.close();
    }
  };
  assert.deepEqual(await execute(true), await execute(false));
  assert.equal(readFileSync(file, "utf8"), "dirty");
});
