import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import { join } from "node:path";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";

import { git } from "./project.js";
import { approved, repository } from "./repository.js";
import { home, model, startServer } from "./server.js";
import { provider } from "./script.js";
import { Store } from "./control.js";
import { openSession, dispatch, exportCandidate } from "./entry.js";

const paths = ["src/greeting.mjs", "labels.json"];
const edits = [
  { file: paths[0], find: "Hello", replace: "Welcome" },
  { file: paths[1], find: "English", replace: "British English" },
];
const request = "Manage " + JSON.stringify({ edits });
function sample() {
  const repo = home();
  mkdirSync(join(repo, "src"));
  git(repo, "init", "-q");
  writeFileSync(
    join(repo, paths[0]),
    "// documentation\n".repeat(500) +
      'export const hello = "Hello";\nthrow Error("repository code must never execute");\n',
  );
  writeFileSync(join(repo, paths[1]), '{"locale":"English"}\n');
  writeFileSync(join(repo, "AGENTS.md"), "unrelated-guidance");
  git(repo, "add", ".");
  git(
    repo,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=offline@example.invalid",
    "commit",
    "-qm",
    "base",
  );
  writeFileSync(join(repo, paths[1]), "uncommitted-private-text");
  return repo;
}

test("real CLI to managed session, scoped Git revision, manual effort and replay", async (t) => {
  const repo = sample(),
    root = home();
  const before = git(repo, "status", "--porcelain");
  let site = await startServer(root, provider());
  t.after(() => site.close());
  const sessionID = await openSession(site, "medium");
  const enter = () => dispatch(root, site, sessionID, repo, paths);
  await site.api.session.prompt({ sessionID, text: "Explain this change" });
  await site.api.experimental.session.wait({ sessionID });
  assert.equal((await enter()).state, "ordinary");
  await site.api.session.synthetic({ sessionID, text: request, resume: false });
  assert.equal((await enter()).state, "ordinary");
  assert(!existsSync(join(root, "tasks.db")));
  const client = site.launch(sessionID, request);
  client.stdout?.resume();
  client.stderr?.resume();
  client.stdin?.end();
  assert.equal((await once(client, "exit"))[0], 0);
  const result = await enter();
  assert(result.state === "accepted");
  assert(
    result.diff.includes("+export const hello") &&
      result.diff.includes("British English"),
  );
  const out = exportCandidate(root, result.digest, join(root, "out"));
  assert(
    readFileSync(join(out, "PR.md"), "utf8").includes(
      git(repo, "rev-parse", "HEAD").trim(),
    ),
  );
  assert.equal(git(repo, "status", "--porcelain"), before);
  assert.equal(
    readFileSync(join(repo, paths[1]), "utf8"),
    "uncommitted-private-text",
  );
  assert(!existsSync(join(root, "candidate", "AGENTS.md")));
  assert(
    !JSON.stringify(site.requests).match(
      /uncommitted-private-text|unrelated-guidance/,
    ),
  );
  const calls = site.requests.filter((b) => b.model === model("astra").id);
  assert(calls.every((b) => b.reasoning?.effort === "medium"));
  const n = site.requests.length;
  assert.deepEqual(await enter(), result);
  assert.equal(site.requests.length, n);
  const exposure = site.ledger.exposure();
  site.close();
  await site.stopped;
  site = await startServer(root, provider());
  assert.deepEqual(await enter(), result);
  assert.equal(site.requests.length, 0);
  assert.equal(site.ledger.exposure(), exposure);
  const db = new Store(join(root, "tasks.db"));
  t.after(() => db.db.close());
  assert.equal(
    db.one("SELECT id FROM workers WHERE role='astra'")!.id,
    sessionID,
  );
  assert.equal(db.all("SELECT * FROM attempts").length, 2);
  assert.equal(db.all("SELECT * FROM workers WHERE role='flash'").length, 2);
  assert.equal(db.all("SELECT * FROM verdicts").length, 2);
});

test("scoped repository denies unsupported paths, commands, extra changes and broken syntax", () => {
  for (const path of [
    "../README.md",
    "a/.git/config",
    "AGENTS.md",
    "private.key",
    "x/.env",
    "file:stream",
    "/etc",
    "opencode.json",
    "a\\b",
  ])
    assert.throws(() => approved([path]));
  const repo = sample();
  assert.throws(
    () => repository(home(), repo, ["other.txt"], request),
    /scope/,
  );
  assert.throws(
    () => repository(home(), repo, paths, request.replace("Hello", "missing")),
    /one exact match/,
  );
  const root = home(),
    work = repository(root, repo, paths, request);
  const dir = join(root, "source");
  assert.throws(() => work.check(dir, "npm test"), /denied/);
  assert.throws(() => work.apply(dir, paths[0], edits[1]), /unauthorised/);
  assert.equal(work.check(dir, work.command).passed, false);
  const broken = repository(
    home(),
    repo,
    paths,
    request.replace("Welcome", 'bad\\"quote'),
  );
  paths.forEach((p, i) =>
    broken.apply(
      dir,
      p,
      i === 0 ? { ...edits[0], replace: 'bad"quote' } : edits[i],
    ),
  );
  assert.deepEqual(broken.check(dir, broken.command), {
    passed: false,
    failed: [paths[0]],
  });
});
