import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { readFileSync, existsSync } from "node:fs";
import { startServer, home, model } from "./server.js";
import { fixture, files } from "./routing.js";
import { manage, proEligible } from "./workflow.js";
import { provider, packet, type Scenario } from "./script.js";
import { Control, Store } from "./control.js";
import { Local } from "./runner.js";
import { begin, gates, integrate, validate, accept } from "./gates.js";
import { edit, verify } from "./project.js";

const one = "Set config port to 8200";
const many = "Set both ports to 8200";
for (const [name, request, mode, attempts, state] of [
  ["one line", one, {}, 1, "accepted"],
  ["multi", many, { third: true }, 2, "accepted"],
  ["competition", one, { compete: true, badEdits: 1 }, 2, "accepted"],
  ["corrections", one, { badEdits: 1, badReviews: 3 }, 4, "accepted"],
  ["exhaustion", one, { badEdits: 9 }, 9, "exhausted"],
  ["direct", one, { badEdits: 9, exception: true }, 9, "accepted"],
  [
    "direct still checked",
    one,
    { badEdits: 9, badReviews: 10, exception: true },
    9,
    "exhausted",
  ],
] as const satisfies readonly (readonly [
  string,
  string,
  Scenario,
  number,
  string,
])[]) {
  test(name, async (t) => {
    const root = home(),
      site = await startServer(root, provider(mode));
    t.after(site.close);
    const sample = fixture(site.managed.directory);
    assert.equal(
      (await manage(root, site, "Why two ports?")).state,
      "ordinary",
    );
    assert.equal(site.requests.length, 0);
    const result = await manage(root, site, request);
    assert.equal(result.state, state);
    sample.check();
    const db = new Store(join(root, "tasks.db"));
    t.after(() => db.db.close());
    const workers = db.all("SELECT * FROM workers");
    const count = (role: string) =>
      workers.filter((w) => w.role === role).length;
    assert.equal(count("flash"), name === "multi" ? 3 : 2);
    for (const r of ["tester", "reviewer", "sol", "astra"])
      assert.equal(count(r), 1);
    assert.equal(new Set(workers.map((w) => w.id)).size, workers.length);
    const a = db.all("SELECT * FROM attempts ORDER BY number");
    assert.equal(a.length, attempts);
    const calls = (role: "astra" | "sol") =>
      JSON.stringify(site.requests.filter((r) => r.model === model(role).id));
    for (const mark of sample.marks) {
      assert(calls("sol").includes(mark));
      assert(!calls("astra").includes(mark));
    }
    assert(
      calls("astra").includes("README.md:3") &&
        calls("astra").includes("config.json:2"),
    );
    assert.equal(
      site.ledger.store.all("SELECT * FROM charges WHERE settled IS NOT NULL")
        .length,
      site.requests.length,
    );
    for (const b of site.requests) {
      const p = packet(b);
      if (p.action !== "explore") assert.equal(b.tools?.length ?? 0, 0);
      if (p.action === "explore")
        assert(!JSON.stringify(b).includes(sample.marks[1 - p.index]));
    }
    const c = new Control(
      db,
      new Local(site),
      "ports",
      String(db.one("SELECT base FROM tasks")!.base),
      request,
    );
    assert(c.original("explorer0", "explore/0").includes(sample.marks[0]));
    const dir = join(root, "candidate");
    assert.throws(
      () => edit(dir, files[0], { file: files[1], port: 22 }),
      /ownership/,
    );
    assert.throws(() => verify(dir, { targets: files, port: 8200 }, "shell"));
    if (name === "multi" || name === "competition") {
      assert.equal(count("developer"), 2);
      assert(
        existsSync(join(root, "work-dev0", ".git")) &&
          existsSync(join(root, "work-dev1", ".git")),
      );
    }
    if (name === "corrections") {
      assert.equal(count("developer"), 2);
      assert.equal(a[0].worker, a[2].worker);
      assert.notEqual(a[2].worker, a[3].worker);
      assert.equal(c.inbox("dev0").length, 2);
      assert.equal(
        db.all("SELECT * FROM turns WHERE key LIKE '%/test'").length,
        4,
      );
    }
    if (attempts === 9) {
      assert.equal(count("developer"), 3);
      assert.equal(a.filter((x) => x.state === "failed").length, 9);
      assert(!site.requests.some((r) => r.model.includes("pro")));
      assert(proEligible(3, 3, 9) && !proEligible(3, 2, 8));
    }
    if (result.state === "accepted") {
      assert.equal(
        readFileSync(join(root, "candidate.diff"), "utf8"),
        result.diff,
      );
      assert.equal(
        result.diff.match(/diff --git/g)?.length,
        request === one ? 1 : 2,
      );
      assert.match(readFileSync(join(root, "PR.md"), "utf8"), /Human review/);
      const n = site.requests.length;
      assert.deepEqual(await manage(root, site, request), result);
      assert.equal(site.requests.length, n);
      await assert.rejects(accept(c, dir, "replay"), /closed/);
      edit(dir, files[1], { file: files[1], port: 8199 });
      await assert.rejects(manage(root, site, request), /strictly equal/);
    } else {
      assert(!existsSync(join(root, "PR.md")));
      assert.throws(() => begin(c, "extra", "dev0"), /limit/);
      const digest = String(c.current().digest);
      const last = db.one("SELECT * FROM verdicts")!;
      assert.throws(() => gates(c, digest, String(last.attempt)), /failed/);
      db.run("DELETE FROM verdicts WHERE role='tester'");
      assert.throws(() => gates(c, digest, String(last.attempt)), /missing/);
      integrate(c, "changed");
      assert.throws(() => gates(c, digest, String(last.attempt)), /stale/);
      assert.equal(db.all("SELECT * FROM verdicts").length, 0);
    }
  });
}
test("inconsistent evidence", () => {
  const r = {
    task: "t",
    attempt: "a",
    revision: "d",
    outcome: "pass" as const,
    issues: [],
    next: "ok",
    evidence: ["file"],
  };
  for (const change of [
    { evidence: [] },
    { revision: "old" },
    { issues: ["unresolved"] },
    { attempt: "wrong" },
  ])
    assert.throws(() => validate({ ...r, ...change }, "t", "a", "d", ["file"]));
});
