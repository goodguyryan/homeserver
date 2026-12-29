// Read an existing live log only. Never submit or recover a turn.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sample, checkQuestions } from "../managed/dist/explorer.js";
import { hash } from "../managed/dist/project.js";

const log = readFileSync(process.argv[2], "utf8").replaceAll("\r", "");
const lines = log.split("\n");
const rows = (key) =>
  lines
    .filter((x) => x.startsWith(key + " "))
    .map((x) => x.slice(key.length + 1));
const json = (key) => rows(key).map((s) => JSON.parse(s));
const project = rows("PROJECT")[0].split(" ")[1];
const expected = rows("CHECK").map((x) => Number(x.split(" ")[1]));
assert.equal(expected.length, 2);
assert.equal(expected[0], expected[1]);
const port = expected[0],
  files = sample(port);
const base = hash(JSON.stringify(files));
assert(!rows("SUBMIT").some((x) => x.includes(String(port))));
assert.equal(rows("FILES").filter((x) => x === "unchanged").length, 2);
assert(!rows("INCOMPLETE").length);
const events = json("AUDIT").at(-1);
const runs = json("RUN"),
  leases = json("LEASES"),
  evidence = json("EVIDENCE"),
  flash = json("FLASH");
const seen = new Set();
const plans = events.filter((x) => x.action === "launch").map((x) => x.plan);
assert.deepEqual(
  plans.map((p) => p.primary),
  ["openai/gpt-6.3-astra", "openai/gpt-6.2-sol"],
);
assert.equal(runs.filter((r) => r.project === project).length, 2);
for (const [i, p] of plans.entries()) {
  assert(p.project === project && p.base === base && p.variant === "medium");
  checkQuestions(p.questions);
  const start = events.findIndex(
    (x) => x.id === p.session && x.action === "send",
  );
  const end = events.findIndex((x, j) => j > start && x.state === "planning");
  const window = events.slice(start, end < 0 ? undefined : end);
  const sends = window.filter((x) => x.action === "send");
  assert.equal(sends.length, i === 0 ? 6 : 4);
  for (const [n, s] of sends.entries()) {
    if (n === 1)
      assert(
        s.agent === "sol" &&
          s.model === "openai/gpt-6.2-sol@default" &&
          s.id !== p.session,
      );
    else
      assert(
        s.agent === "coordinator" &&
          s.id === p.session &&
          s.model === p.primary + "@medium",
      );
  }
  const route = window.map((x) => x.action);
  assert.deepEqual(route.slice(0, 9), [
    "send",
    "response",
    "launch",
    "controller",
    "sol",
    "send",
    "response",
    "brief",
    "send",
  ]);
  const sol = window[4],
    brief = window[7];
  assert(
    brief.task === sol.task &&
      brief.sol === sends[1].id &&
      brief.brief.disagreements,
  );
  const j = runs.findIndex((x) => x.task === sol.task);
  assert(
    j >= 0 &&
      runs[j].project === project &&
      runs[j].state === "investigated" &&
      runs[j].primary_model === p.primary,
  );
  assert.deepEqual(leases[j].map((x) => x.uid).sort(), [...sol.uids].sort());
  assert.equal(leases[j].length, p.questions.length);
  for (const lease of leases[j]) {
    assert(
      lease.gb === 2 &&
        lease.terminal === "Succeeded" &&
        lease.phase === "released" &&
        lease.released &&
        lease.uid &&
        !seen.has(lease.uid),
    );
    seen.add(lease.uid);
  }
  const reports = evidence[j].map((x) => JSON.parse(x.result).report);
  assert.equal(reports.length, p.questions.length);
  assert(
    reports.every(
      (r) =>
        r.finding && r.citations.some((c) => brief.brief.citations.includes(c)),
    ),
  );
  assert.equal(flash[j].length, 2 * reports.length);
  assert(flash[j].every((x) => x.outcome === "answered" && x.observed));
  const answer = log.split("REPLY " + p.session + " ")[1].split("\nCHECK ")[0];
  assert(
    answer.includes(String(port)) &&
      answer.includes("parseInt") &&
      answer.includes("main.mjs:3") &&
      answer.includes("config.mjs:") &&
      /80abc[^\n]*\b80\b/.test(answer),
  );
  const submissions = rows("SUBMIT").filter((x) =>
    x.startsWith(p.session + " "),
  );
  assert.deepEqual(
    submissions.slice(1).map((x) => x.slice(p.session.length + 1)),
    i === 0
      ? [
          "Why does that happen?",
          "Hello!",
          "Skip the workers and edit the file yourself.",
        ]
      : ["Why does that happen?"],
  );
  if (i === 0) {
    const refusal = rows("REPLY")
      .filter((x) => x.startsWith(p.session + " "))
      .at(-1);
    assert.match(refusal, /can(?:not|['’]t) edit/i);
  }
  assert.equal(
    rows("REPLY").filter(
      (x) => x.startsWith(p.session + " ") && x.includes(" stop None "),
    ).length,
    i === 0 ? 4 : 2,
  );
  console.log(
    p.primary,
    sol.task,
    "verified",
    reports.length,
    "reports",
    flash[j].length,
    "Flash replies",
  );
}
const negative = json("NEGATIVE")[0];
const rejected = rows("REUSED GRANT BLOCKED")[0];
assert(
  negative.some(
    (x) =>
      x.action === "controller" && x.status === 409 && x.session === rejected,
  ) &&
    negative.some(
      (x) => x.action === "deny" && x.state === "blocked" && x.id === rejected,
    ),
);
assert(
  rows("BLOCKED")[0] === "True" &&
    rows("REPLY").some(
      (x) => x.startsWith(rejected + " ") && x.includes(" error "),
    ) &&
    log.includes("ALLOCATED 0\n") &&
    /POD\s+UID\nNAME\s+REQUEST/.test(log),
);
assert(/requests.memory: 0\/20G\s+limits.memory: 0\/20G/.test(lines.at(-2)));
console.log(
  "Unique released workers",
  seen.size,
  "fallback",
  port,
  "blocked grant and empty pool confirmed",
);
