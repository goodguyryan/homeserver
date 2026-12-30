import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  existsSync,
} from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import test from "node:test";
import { home, model, startServer } from "../managed/dist/server.js";
import { workspaceProfile } from "../native/profile.mjs";

// Explicit suite: running this against a stock CLI MUST fail, never skip.
test("required native plugin across replacement, reload and restart", async (t) => {
  assert(process.env.OPENCODE_TEST_BINARY);
  const state = home(),
    root = join(state, "investigations");
  const directory = join(root, "Tickets"),
    location = { directory };
  const config = join(root, ".opencode"),
    profile = join(config, "opencode.json");
  const loader = join(config, "plugins", "workspace.js");
  mkdirSync(join(config, "plugins"), { recursive: true });
  mkdirSync(directory);
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        ...args,
      ],
      { cwd: directory, encoding: "utf8" },
    ).trim();
  git("init", "-q");
  writeFileSync(join(directory, "index.ts"), "export const rate = 12;");
  git("add", ".");
  git("commit", "-qm", "fixture");
  const revision = git("rev-parse", "HEAD");
  const settings = { ...workspaceProfile(), providers: undefined };
  const restore = () => writeFileSync(profile, JSON.stringify(settings));
  restore();
  let grants = 0;
  const controller = createServer((_, r) => {
    grants++;
    r.writeHead(409).end();
  }).listen(0, "127.0.0.1");
  await once(controller, "listening");
  t.after(() => controller.close());
  const grant = { state, root, secret: randomUUID(), workspace: randomUUID() };
  let hold, site, ui;
  const start = async () => {
    site = await startServer(state, async () => {
      if (hold) {
        hold.started.resolve();
        await hold.end.promise;
        return "OLD ANSWER";
      }
      return "loopback reply";
    });
  };
  await start();
  t.after(async () => {
    await ui?.close();
    site.close();
  });
  const valid = () => {
    const url =
      JSON.parse(
        readFileSync(join(state, "config", "opencode", "opencode.json")),
      ).providers.openai.settings.baseURL + "/responses";
    const fixture = {
      url,
      controller:
        "http://127.0.0.1:" + controller.address().port + "/investigate",
    };
    writeFileSync(
      loader,
      "import {workspacePlugin} from " +
        JSON.stringify(
          new URL("../native/workspace.mjs", import.meta.url).href,
        ) +
        ";export default workspacePlugin(" +
        JSON.stringify(grant) +
        "," +
        JSON.stringify(fixture) +
        ");",
    );
  };
  const reload = async () => {
    const { baseUrl, headers } = site.connection;
    const r = await fetch(baseUrl + "/api/location/reload", {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(30000),
    });
    assert(r.ok, String(r.status));
  };
  const create = async (where, agent) => ({
    sessionID: (
      await site.api.session.create({
        location: where,
        title: "Guard check",
        agent,
        model: model("astra", "medium"),
      })
    ).id,
  });
  const session = await create(location, "coordinator");
  const latest = async (q) => {
    await site.api.experimental.session.wait(q, {
      signal: AbortSignal.timeout(25000),
    });
    return (await site.api.session.context(q)).findLast(
      (m) => m.type === "assistant",
    );
  };
  const prompt = async (q = session) => {
    await site.api.session.prompt({ ...q, text: "Hello" });
    return latest(q);
  };
  if (process.env.GUARD_BROWSER) {
    const { browserProbe } = await import("./web.mjs");
    ui = await browserProbe(site, session);
  }
  const blocked = async (label, q = session) => {
    const sent = site.requests.length;
    const check = (m) => {
      assert.equal(m.finish, "error", JSON.stringify(m));
      assert.match(m.error.message, /workspace\.native.*reload/i);
    };
    check(await prompt(q));
    if (ui && q === session) {
      await ui.prompt(true);
      check(await latest(q));
    }
    assert.equal(site.requests.length, sent);
    assert.equal(grants, 0);
    assert.equal(git("rev-parse", "HEAD"), revision);
    assert.equal(git("status", "--porcelain", "--untracked-files=all"), "");
    t.diagnostic(label + " blocked before inference and controller");
  };
  const allowed = async (q = session) => {
    const m = await prompt(q);
    assert.equal(m.finish, "stop", JSON.stringify(m));
    assert.match(JSON.stringify(m.content), /loopback reply/);
  };
  await blocked("missing loader");
  await allowed(await create(site.normal, "build"));
  valid();
  await reload();
  await allowed();
  if (ui) await ui.prompt(false);
  const audit = join(state, "audit");
  const setups = () =>
    readFileSync(audit, "utf8")
      .split("\n")
      .filter((line) => line.includes('"action":"ready"')).length;
  const count = setups();
  hold = { started: Promise.withResolvers(), end: Promise.withResolvers() };
  const pending = prompt();
  try {
    await Promise.race([
      hold.started.promise,
      pending.then(() => assert.fail("expected held request")),
    ]);
    unlinkSync(loader);
  } finally {
    hold.end.resolve();
  }
  const stale = await pending;
  hold = undefined;
  assert.equal(stale.finish, "error");
  assert.doesNotMatch(JSON.stringify(stale), /OLD ANSWER/);
  await blocked("existing session after removal");
  writeFileSync(
    loader,
    'export default {id:"workspace.native",setup(){throw Error("failed setup")}}',
  );
  await reload();
  await blocked("failed setup");
  writeFileSync(loader, 'export default {id:"workspace.native",setup(){}}');
  await reload();
  await blocked("no enforcing hooks");
  valid();
  unlinkSync(profile);
  await reload();
  await blocked("missing profile", await create(location, "build"));
  restore();
  await reload();
  await allowed();
  assert(setups() > count);
  await ui?.close();
  ui = undefined;
  site.close();
  await site.stopped;
  assert(existsSync(audit));
  unlinkSync(loader);
  await start();
  if (process.env.GUARD_BROWSER) {
    const { browserProbe } = await import("./web.mjs");
    ui = await browserProbe(site, session);
  }
  await blocked("old setup after restart");
  valid();
  await reload();
  await allowed();
  if (ui) await ui.prompt(false);
  assert.equal(grants, 0);
});
