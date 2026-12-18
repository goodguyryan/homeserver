import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { home } from "./server.js";
import { approved } from "./repository.js";
import { provider } from "./script.js";
import {
  localServer,
  openSession,
  dispatch,
  exportCandidate,
} from "./entry.js";

const args = process.argv.slice(2);
const stdin = args[0] === "--stdin";
if (stdin) args.shift();
const [repo, ...paths] = args;
assert(
  repo && paths.length,
  "Specify a disposable Git root and approved tracked paths.",
);
const files = approved(paths);
const prompt = stdin ? readFileSync(0, "utf8").trim() : undefined;
if (stdin) assert(prompt?.startsWith("Manage "), "Expected a Manage request");

const root = home();
const site = await localServer(root, provider());
try {
  const id = await openSession(site);
  const client = site.launch(id, prompt);
  const exit = once(client, "exit");
  let closed = false;
  client.once("exit", () => {
    closed = true;
  });
  try {
    if (stdin) {
      client.stdout?.resume();
      client.stderr?.resume();
      client.stdin?.end();
      assert.equal((await exit)[0], 0, "OpenCode input failed");
    }
    let output: string | undefined;
    while (stdin || !closed) {
      const result = await dispatch(root, site, id, resolve(repo), files);
      if (result.state === "accepted") {
        output = exportCandidate(root, result.digest);
        break;
      }
      if (result.state === "exhausted" || stdin) throw Error(result.state);
      await delay(400);
    }
    if (!stdin && !closed) await exit;
    if (output) console.log("Review the local diff and draft in", output);
  } finally {
    if (client.exitCode === null) client.kill();
  }
} finally {
  site.close();
}
