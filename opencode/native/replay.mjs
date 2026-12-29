// Read-only replay of the demo watcher. Run after the final audit is flushed.
// Pass the initial install log followed by one or more private observer logs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkQuestions } from "../managed/dist/explorer.js";
const lines = process.argv.slice(2).flatMap((file) => {
  const bytes = readFileSync(file);
  return bytes
    .toString(bytes[0] === 255 ? "utf16le" : "utf8")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/);
});
const events = [...new Set(lines.filter((l) => l.startsWith('{"at":')))].map(
  (l) => JSON.parse(l),
);
const tasks = new Map(),
  versions = new Map();
let active;
for (const line of lines) {
  if (line.startsWith("RUN ")) {
    active = JSON.parse(line.slice(4));
    tasks.set(active.task, active);
  }
  if (/^(LEASES|EVIDENCE|FLASH) /.test(line)) {
    const i = line.indexOf(" ");
    active[line.slice(0, i)] = JSON.parse(line.slice(i + 1));
  }
  const local = line.match(
    /^(?:PROJECT \S+|REVISION) ([a-f0-9]{40}) (?:minTimeout: |str.length > )(\d+)/,
  );
  if (local) versions.set(local[1], local[2]);
}
const released = events.filter((e) => e.action === "released");
const seen = new Set(),
  turns = new Set();
let replies = 0;
const verified = new Set();
for (const end of released) {
  const run = tasks.get(end.task);
  assert(
    run?.state === "investigated" &&
      run.session === end.id &&
      run.message === end.message,
  );
  const turn = run.session + "/" + run.message;
  assert(!turns.has(turn));
  turns.add(turn);
  const launches = events.filter(
    (e) =>
      e.action === "launch" &&
      e.plan.session === run.session &&
      e.plan.message === run.message,
  );
  assert.equal(launches.length, 1);
  const p = launches[0].plan;
  checkQuestions(p.questions);
  assert(
    p.primary === run.primary_model &&
      p.primary + "@" + p.variant === end.model &&
      p.project === run.project &&
      p.base === run.base &&
      p.revision === run.revision,
  );
  const sol = events.find((e) => e.action === "sol" && e.task === end.task);
  const brief = events.find((e) => e.action === "brief" && e.task === end.task);
  assert(
    sol.session === run.session &&
      brief.session === run.session &&
      brief.sol !== run.session,
  );
  const start = events.findIndex(
    (e) =>
      e.action === "route" && e.id === run.session && e.message === run.message,
  );
  assert(start >= 0);
  const sends = events
    .slice(start, events.indexOf(end))
    .filter(
      (e) =>
        e.action === "send" && (e.id === run.session || e.id === brief.sol),
    );
  assert.deepEqual(
    sends.map((e) => [e.id, e.agent, e.model]),
    [
      [run.session, "coordinator", end.model],
      [brief.sol, "sol", "openai/gpt-6.2-sol@default"],
      [run.session, "coordinator", end.model],
    ],
  );
  assert.equal(run.LEASES.length, p.questions.length);
  assert.deepEqual([...sol.uids].sort(), run.LEASES.map((l) => l.uid).sort());
  for (const l of run.LEASES) {
    assert(
      l.uid &&
        l.gb === 2 &&
        l.phase === "released" &&
        l.released &&
        !seen.has(l.uid),
    );
    seen.add(l.uid);
  }
  assert.equal(run.FLASH.length, p.questions.length * 2);
  assert(run.FLASH.every((x) => x.observed === 1 && x.outcome === "answered"));
  replies += run.FLASH.length;
  const reports = run.EVIDENCE.map((x) => JSON.parse(x.result).report);
  assert.equal(reports.length, p.questions.length);
  const refs = brief.brief.citations;
  assert(
    reports.every((r) => r.citations.some((c) => refs.includes(c))) &&
      refs.every((c) => reports.some((r) => r.citations.includes(c))),
  );
  const value = versions.get(run.revision);
  assert(value);
  if (JSON.stringify(brief.brief).includes(value)) {
    verified.add(run.revision);
    assert(reports.some((r) => r.finding.includes(value)));
    assert(!JSON.stringify(p.questions).includes(value));
  }
  console.log(
    run.project,
    run.task.slice(0, 8),
    end.model,
    run.revision.slice(0, 10),
    brief.sol,
    sol.uids.map((uid) => uid.slice(0, 8)),
    JSON.stringify(brief.brief).includes(value) ? value : "other concern",
  );
}
assert(released.length >= 4);
const [first, second, switched, other] = released;
const runs = [second, switched, other].map((e) => tasks.get(e.task));
assert.equal(switched.id, first.id);
assert.notEqual(switched.model, first.model);
assert.notEqual(other.id, first.id);
assert.equal(runs[0].project, runs[1].project);
assert.notEqual(runs[0].project, runs[2].project);
for (const k of ["revision", "base"])
  assert.equal(new Set(runs.map((r) => r[k])).size, 3);
assert(runs.every((r) => verified.has(r.revision)));
const synth = events.filter(
  (e) => e.action === "brief" && runs.some((r) => e.task === r.task),
);
assert.equal(new Set(synth.map((e) => e.sol)).size, 3);
for (const t of tasks.values())
  assert(t.LEASES.every((l) => l.phase === "released" && l.released));
const withheld = [...tasks.values()].filter(
  (run) => !released.some((e) => e.task === run.task),
);
const charges = withheld.flatMap((run) => run.FLASH);
console.log(
  "Unreleased trials",
  withheld.length,
  "observed replies",
  charges.filter((x) => x.observed === 1).length,
  "uncertain",
  charges.filter((x) => x.outcome === "uncertain").length,
);
if (released.length >= 5) {
  const fifth = released[4];
  assert.equal(fifth.id, other.id);
  assert.equal(fifth.model, other.model);
  assert.equal(
    events.find((e) => e.action === "brief" && e.task === fifth.task).sol,
    events.find((e) => e.action === "brief" && e.task === other.task).sol,
  );
  const after = events.slice(events.indexOf(other) + 1, events.indexOf(fifth));
  assert.deepEqual(
    after
      .filter((e) => e.id === other.id && e.action === "route")
      .map((e) => e.state),
    ["followup", "plan"],
  );
  assert.equal(
    after.filter((e) => e.action === "launch" && e.plan.session === other.id)
      .length,
    1,
  );
}
const refusal = events.find(
  (e) => e.id === first.id && e.action === "route" && e.state === "refuse",
);
assert(
  refusal &&
    !events.some(
      (e) => e.action === "launch" && e.plan.message === refusal.message,
    ),
);
const root = released[0].id;
assert.equal(released[1].id, root);
assert.equal(released[1].model, released[0].model);
assert.equal(
  tasks.get(released[0].task).revision,
  tasks.get(released[1].task).revision,
);
assert.equal(
  new Set(
    released
      .slice(0, 2)
      .map(
        (r) =>
          events.find((e) => e.action === "brief" && e.task === r.task).sol,
      ),
  ).size,
  1,
);
const initial = events.slice(0, events.indexOf(released[1]) + 1);
assert.deepEqual(
  initial
    .filter((e) => e.id === root && e.action === "route")
    .map((e) => e.state),
  ["plan", "followup", "chat", "plan"],
);
assert.equal(
  initial.filter((e) => e.action === "launch" && e.plan.session === root)
    .length,
  2,
);
assert.equal(
  lines.filter((x) => x.startsWith("ALLOCATED ")).at(-1),
  "ALLOCATED 0",
);
assert.match(
  lines.filter((x) => x.startsWith("worker-pool ")).at(-1),
  /0\/20G.*0\/20G/,
);
console.log(
  "Verified",
  turns.size,
  "released turns,",
  seen.size,
  "unique UIDs,",
  replies,
  "observed replies. Idle pool. Failed turns excluded.",
);
