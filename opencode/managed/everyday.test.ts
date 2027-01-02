import assert from "node:assert/strict";
import { test } from "node:test";
import { createHmac, randomUUID } from "node:crypto";
import { join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { enableWorkspace, verify, type Plan } from "./investigation.js";
import { Store } from "./control.js";
import { home } from "./server.js";
import { git, hash } from "./project.js";
import { digest, snapshot } from "./snapshot.js";
import { buildTree, keepLocal, integrate, complete } from "./buildTree.js";
import {
  Session,
  inputDigest,
  verifyReceipt,
  type Binding,
} from "./contract.js";
import { changeGeneration, type ChangePacket } from "./changeWorker.js";
import { testProject } from "./projectChecks.js";

test("workspace enrollment follows commits, but not another project, a revoked grant, or re-enrollment", () => {
  const db = new Store(":memory:");
  const { workspace, secret } = enableWorkspace(db),
    enrollment = randomUUID();
  const project = "time-utils";
  const register = (id: string) =>
    db.run(
      "INSERT INTO native_enrollment VALUES(?,?,?,'{}')",
      workspace,
      project,
      id,
    );
  const plan = (revision: string, repository = project): Plan => {
    const tree = {
      repository,
      revision,
      files: { "index.js": "module.exports=1" },
      dirty: false,
      omitted: 0,
      development: true as const,
    };
    return {
      workspace,
      project: repository,
      tree,
      base: digest(tree),
      issued: Date.now(),
      enrollment,
      generation: randomUUID() + "/" + randomUUID(),
      primary: "openai/gpt-6.2-sol",
      variant: "medium",
      questions: ["Locate the duration parser", "Identify length limits"],
      session: "ses_new",
      message: "msg_new",
      call: "plan",
      objective: "Support new duration units",
    };
  };
  const authorize = (p: Plan) =>
    verify(
      db,
      p,
      createHmac("sha256", secret).update(JSON.stringify(p)).digest("hex"),
      true,
    );
  const initial = plan("a".repeat(40));
  assert.throws(() => authorize(initial));
  register(enrollment);
  authorize(initial);
  authorize(plan("b".repeat(40)));
  assert.throws(() => authorize(plan("a".repeat(40), "other")));
  assert.throws(() => authorize({ ...initial, explorerGB: 8 }));
  db.run("DELETE FROM native_enrollment");
  assert.throws(() => authorize(initial));
  register(randomUUID());
  assert.throws(() => authorize(initial));
  db.db.close();
});
test("a green JavaScript project supports a staged red check, focused edits and a fresh task from the kept commit", async () => {
  const root = home(),
    repo = join(root, "duration");
  mkdirSync(repo);
  git(repo, "init", "-q");
  const source = "module.exports = n => n * 60;\n";
  const files = {
    "duration.cjs": source,
    "usage.test.cjs":
      "require('node:assert/strict').equal(require('./duration.cjs')(5),300);\n",
    "large.js": "// unrequested context\n".repeat(1800),
  };
  for (const [name, data] of Object.entries(files))
    writeFileSync(join(repo, name), data);
  git(repo, "add", ".");
  git(
    repo,
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "base",
  );
  writeFileSync(join(repo, "duration.cjs"), "dirty");
  writeFileSync(join(repo, "other.txt"), "untracked");
  const status = git(repo, "status", "--porcelain");
  const original = snapshot(root, repo, "develop");
  const tree = buildTree(repo, original);
  const recipe = {
    dependencies: "none" as const,
    checks: { tests: ["node", "--test", "usage.test.cjs"] },
  };
  assert.equal(testProject(root, ".", tree, recipe).tests, 0);
  const p: ChangePacket = {
    action: "change",
    tree,
    recipe,
    goal: "Extend duration conversion",
    edits: [],
  };
  const b: Binding = {
    version: 1,
    task: "test",
    session: randomUUID(),
    grant: randomUUID(),
    base: tree.digest,
    attempt: "one",
    role: "developer",
    gb: 2,
    generation: "",
    sequence: 0,
    dispatch: "",
    expires: Date.now() + 60000,
    input: "",
    uid: randomUUID(),
  };
  b.generation = changeGeneration(b, p);
  const session = new Session(home(), b.uid, b.generation, b.role, ".");
  const step = async (answer?: object) => {
    const prompt =
      "P2:" +
      JSON.stringify({
        ...p,
        answer: answer ? JSON.stringify(answer) : undefined,
      });
    const sequence = ++b.sequence;
    const a = {
      prompt,
      badReviews: 0,
      binding: {
        ...b,
        sequence,
        dispatch: String(sequence),
        input: inputDigest(prompt, 0),
      },
    };
    const reply = session.run(a);
    assert.equal(session.run(a), reply);
    const r = await reply;
    verifyReceipt(a, r);
    const v = JSON.parse(r.text);
    if (v.edits) p.edits = v.edits;
    if (v.observation || v.result)
      p.observation = JSON.stringify(v.observation ?? v.result);
    return v;
  };
  assert(!(await step()).ask.includes("unrequested context"));
  await step({ search: "n * 60" });
  assert((await step()).ask.includes("duration.cjs:1"));
  await step({ read: "duration.cjs" });
  assert((await step()).ask.includes("1 module.exports"));
  const change = { path: "duration.cjs", find: "n * 60", replace: "n * 61" };
  const red = await step({ changes: [change], run: "tests" });
  assert.equal(red.result.tests, 1);
  assert((await step()).ask.includes("305 !== 300"));
  const green = await step({
    changes: [
      { path: "duration.cjs", find: "n * 61", replace: "Number(n) * 60" },
    ],
    run: "tests",
  });
  assert.equal(green.result.tests, 0);
  await step();
  const submitted = await step({ submit: true });
  const verified = integrate(tree, submitted.edits);
  assert.equal(submitted.digest, verified.digest);
  assert.equal(testProject(root, ".", verified, recipe).tests, 0);
  const branch = "candidate-" + verified.digest.slice(0, 12);
  const kept = keepLocal(
    repo,
    original,
    submitted.edits,
    branch,
    verified.digest,
    () => {},
  );
  const fresh = snapshot(root, repo, "develop", branch);
  assert.equal(fresh.revision, kept);
  assert.deepEqual(buildTree(repo, fresh).files, verified.files);
  const next = [
    {
      path: "duration.cjs",
      before: hash(fresh.files["duration.cjs"]),
      after: source + "// documentation\n",
    },
  ];
  const second = integrate(buildTree(repo, fresh), next);
  git(repo, "update-ref", "refs/heads/" + branch, original.revision, kept);
  assert.throws(
    () =>
      keepLocal(repo, fresh, next, "candidate-fresh", second.digest, () => {}),
    /Stale/,
  );
  assert.equal(git(repo, "status", "--porcelain"), status);
  assert.equal(git(repo, "rev-parse", "HEAD").trim(), original.revision);
});
test("unsafe inputs and missing executable checks fail closed", () => {
  const root = home();
  for (const name of [
    ".env",
    "bad/../file.js",
    "keys/token.js",
    "../.git/config",
    "./unsafe.js",
  ])
    assert.throws(() => complete("1".repeat(40), { [name]: "text" }));
  const tree = complete("a".repeat(40), { "app.js": "console.log(1)" });
  assert.throws(() =>
    testProject(root, ".", tree, {
      directory: "../",
      checks: { tests: ["node", "--test"] },
    }),
  );
  assert.throws(() =>
    testProject(root, ".", tree, { checks: { tests: ["sh", "-c", "true"] } }),
  );
  assert.throws(() => testProject(root, ".", tree, { checks: {} }));
  assert.notEqual(testProject(root, ".", tree).tests, 0);
});
