import assert from "node:assert/strict";
import { join } from "node:path";
import { Control, Store, grant } from "./control.js";
import { Local, type Endpoint, type Runner } from "./runner.js";
import { checkout, read, hash, verify } from "./project.js";
import { ports, type Work } from "./work.js";
import {
  integrate,
  record,
  accept,
  publishLocal,
  begin,
  type Result,
} from "./gates.js";

function runOnce(
  c: Control,
  attempt: string,
  digest: string,
  run: () => ReturnType<typeof verify>,
): ReturnType<typeof verify> {
  const db = c.store;
  const saved = db.tx(() => {
    c.open();
    const old = db.one(
      "SELECT * FROM runs WHERE task=? AND attempt=?",
      c.task,
      attempt,
    );
    if (old) {
      assert(
        old.digest === digest && old.outcome,
        "test outcome uncertain or candidate changed",
      );
      return JSON.parse(String(old.outcome));
    }
    db.run("INSERT INTO runs VALUES(?,?,?,NULL)", c.task, attempt, digest);
  });
  if (saved) return saved;
  let result: ReturnType<typeof verify>;
  try {
    result = run();
  } catch (e) {
    db.run(
      "UPDATE tasks SET state='blocked test dependency' WHERE task=?",
      c.task,
    );
    throw e;
  }
  db.run(
    "UPDATE runs SET outcome=? WHERE task=? AND attempt=?",
    JSON.stringify(result),
    c.task,
    attempt,
  );
  return result;
}
export function proEligible(session: number, attempt: number, total: number) {
  return session === 3 && attempt === 3 && total === 9;
}
export async function manage(
  root: string,
  site: Endpoint,
  request: string,
  effort = "high",
  runner: Runner = new Local(site),
  work: Work | undefined = ports(root, request),
  rootSession?: string,
) {
  if (!work) return { state: "ordinary" as const };
  const { revision, files, targets, command, inspect } = work;
  const db = new Store(join(root, "tasks.db"));
  try {
    const c = new Control(db, runner, work.task, revision, request, effort);
    const dir = checkout(root, "candidate");
    const prior = new Map(
      files.map((file) => [file, read(join(root, "source"), file, files)]),
    );
    if (c.current().state === "accepted")
      return {
        state: "accepted" as const,
        ...publishLocal(root, c, dir, inspect, command),
      };
    await c.bootstrap(rootSession);
    const plan = JSON.parse(
      (await c.ask("astra", "plan", { action: "plan", request })).text,
    );
    assert(
      [2, 3].includes(plan.explorers) && typeof plan.compete === "boolean",
    );
    await c.authorise("sol", grant("sol", "brief, integration and feedback"));
    await work.explore(c, plan.explorers);
    const scopes = plan.compete ? [...targets, targets[0]] : targets;
    await c.authorise("tester", grant("tester", command));
    await c.authorise("reviewer", grant("reviewer", "candidate diff"));
    let total = 0,
      sessions = 0;
    const failed: string[] = [];
    let active = scopes.map((file, i) => ({
      file,
      slot: "dev" + i,
      count: 0,
      feedback: "",
    }));
    let direct = false;
    for (let round = 1; ; round++) {
      const key = "round/" + round;
      if (
        total + active.length > 9 ||
        sessions + active.filter((d) => !d.count).length > 3
      ) {
        if (total !== 9 || sessions !== 3 || direct)
          return { state: "exhausted" as const };
        const exception = JSON.parse(
          (
            await c.ask("astra", "exception", {
              action: "exception",
              failed,
              request,
              total,
            })
          ).text,
        );
        if (exception.allow !== true) return { state: "exhausted" as const };
        await c.decision("direct", { failed, total, request });
        direct = true;
      }
      const jobs: typeof active = direct
        ? active.map((d) => ({ ...d, slot: "astra" }))
        : active;
      const assigned: Array<
        (typeof active)[number] & { id: string; number: number }
      > = [];
      for (const job of jobs) {
        if (!direct && !job.count) {
          const scope = JSON.stringify({
            file: job.file,
            request,
            previousFailures: failed,
            instructions: failed.length
              ? "Recheck rejected revision and resolve listed failures"
              : "Implement assigned file",
          });
          await c.authorise(job.slot, grant("developer", scope));
          sessions++;
        }
        const id = direct
          ? "exception"
          : begin(c, key + "/" + job.slot, job.slot);
        assigned.push({ ...job, id, number: direct ? total : ++total });
      }
      const proposals = await Promise.all(
        assigned.map(async (job) => {
          const developer = checkout(root, "work-" + job.slot);
          const previous = prior.get(job.file);
          const answer = await c.ask(job.slot, key + "/edit/" + job.slot, {
            action: "edit",
            file: job.file,
            ...work.instruction(job.file),
            previous,
            number: direct ? 0 : job.number,
            attempt: job.id,
            feedback: job.feedback,
          });
          const change = JSON.parse(answer.text);
          work.apply(developer, job.file, change);
          return { ...job, change, content: read(developer, job.file, files) };
        }),
      );
      const owners = proposals.map((p) => ({
        slot: p.slot,
        file: p.file,
        digest: hash(p.content),
      }));
      const integration = JSON.parse(
        (
          await c.ask("sol", key + "/integration", {
            action: "integrate",
            owners,
          })
        ).text,
      );
      assert.deepEqual(integration, { owners });
      const selected = [];
      for (const file of new Set(
        (integration.owners as typeof owners).map((o) => o.file),
      )) {
        const options = proposals.filter((p) => p.file === file);
        let pick = options[0];
        if (options.length > 1) {
          const candidates = options.map((o) => ({
            slot: o.slot,
            content: o.content,
          }));
          const choice = JSON.parse(
            (
              await c.ask("astra", key + "/conflict", {
                action: "choose",
                file,
                candidates,
              })
            ).text,
          );
          const winner = options.find(
            (o) =>
              o.slot === choice.pick.slot && o.content === choice.pick.content,
          );
          assert(winner, "unresolved conflict");
          pick = winner;
        }
        selected.push(pick);
        work.apply(dir, file, pick.change);
        prior.set(file, pick.content);
      }
      const candidate = inspect(dir, revision);
      const attempt = selected.map((p) => p.id).join("+");
      const identity = { task: c.task, attempt, revision: candidate.digest };
      integrate(c, candidate.digest);
      const diffHash = hash(candidate.diff);
      const test = JSON.parse(
        (
          await c.ask("tester", key + "/test", {
            action: "test",
            identity,
            command,
          })
        ).text,
      );
      const run = runOnce(c, attempt, candidate.digest, () =>
        work.check(dir, test.command),
      );
      const refs = [command, hash(JSON.stringify(run))];
      const tested: Result = {
        ...identity,
        outcome: run.passed ? "pass" : "fail",
        evidence: refs,
        issues: run.failed,
        next: run.passed ? "review" : "revise",
      };
      record(c, "tester", tested, refs, attempt);
      const review = JSON.parse(
        (
          await c.ask("reviewer", key + "/review", {
            action: "review",
            identity,
            round,
            ...work.review,
            ...candidate,
            diffHash,
          })
        ).text,
      ) as Result;
      record(c, "reviewer", review, [diffHash], attempt);
      assert.equal(inspect(dir, revision).digest, candidate.digest);
      if (run.passed && review.outcome === "pass") {
        await accept(c, dir, attempt, inspect);

        return {
          state: "accepted" as const,
          ...publishLocal(root, c, dir, inspect, command),
        };
      }
      if (direct) return { state: "exhausted" as const };
      const issues = [...tested.issues, ...review.issues];
      failed.push(key + " " + candidate.digest + " " + issues.join(", "));
      active = [];
      for (const job of proposals) {
        const retry =
          selected.includes(job) &&
          (!run.failed.length || run.failed.includes(job.file));
        db.run(
          "UPDATE attempts SET state=?,summary=? WHERE id=?",
          retry ? "failed" : "retired",
          JSON.stringify(issues),
          job.id,
        );
        if (!retry) continue;
        const feedback = JSON.parse(
          (
            await c.ask("sol", key + "/feedback/" + job.slot, {
              action: "feedback",
              file: job.file,
              ...work.instruction(job.file),
              issues,
            })
          ).text,
        ).feedback;
        assert(
          typeof feedback === "string" &&
            feedback.includes(job.file) &&
            feedback.length <= 512,
        );
        if (job.count < 2) {
          const message = key + "/mail/" + job.slot;
          if (!c.inbox(job.slot).some((m) => m.key === message))
            c.relay(message, "sol", job.slot, feedback);
          active.push({
            file: job.file,
            slot: job.slot,
            count: job.count + 1,
            feedback,
          });
        } else
          active.push({
            file: job.file,
            slot: "replacement" + sessions + "_" + job.slot,
            count: 0,
            feedback,
          });
      }
      assert(active.length, "unresolved failure");
    }
  } finally {
    db.db.close();
  }
}
