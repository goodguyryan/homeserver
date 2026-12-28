import assert from "node:assert/strict";
import { grant, type Store } from "./control.js";
import type { Worker } from "./runner.js";
import { draft } from "./profiles.js";
import {
  checkedResolution,
  resolutionRequest,
  checkedCorrection,
  correctionRequest,
} from "./resolution.js";
import { hash } from "./project.js";
import { digest } from "./candidate.js";
import type { SQLOutputValue } from "node:sqlite";

// Check the durable task, exact authorisation and completed evidence again in
// the sender, including the last-hop callback. No provider gets a test script.
export function projectTurn(
  db: Store,
  w: Worker,
  row: Record<string, SQLOutputValue>,
  text: string,
) {
  const task = String(row.task),
    key = String(row.turnKey),
    base = String(row.base);
  const { profile, request } = draft(db, String(row.approvalScope));
  const goal = JSON.stringify({
    objective: request.objective,
    criteria: request.criteria,
  });
  const paths = Object.keys(profile.files);
  const packet = JSON.parse(text.slice(3));
  const done = (name: string) => {
    const t = db.one(
      "SELECT result FROM turns WHERE task=? AND key=? AND state='done'",
      task,
      name,
    );
    assert(t, "missing evidence");
    return JSON.parse(String(t.result));
  };
  assert(base === profile.base && request.effort === w.effort);
  const active = db.one(
    "SELECT id, number FROM attempts WHERE task=? AND state='active'",
    task,
  );
  const n = Number(active?.number);
  const identity = { task, attempt: active?.id, revision: row.digest };
  const format = packet.format;
  const findings = () => {
    const brief = done("findings"),
      plan = done("plan");
    if (
      db.one(
        "SELECT 1 FROM turns WHERE task=? AND key='resolution' AND state='done' AND worker=(SELECT id FROM workers WHERE task=? AND slot='astra')",
        task,
        task,
      )
    ) {
      const request = resolutionRequest(task, base, goal, plan, brief);
      return {
        ...brief,
        resolution: checkedResolution(done("resolution"), request.reference),
      };
    }
    assert.deepEqual(done("decision/resolve"), {
      approve: { task, base, key: "resolve", proposal: { goal, plan, brief } },
    });
    return brief;
  };
  const correction = (number: number) => {
    const change = done("patch/" + number),
      rerun = done("verify/" + number);
    assert.deepEqual(rerun.identity, change.identity);
    assert(
      rerun.passed === true &&
        change.identity.task === task &&
        change.identity.revision === row.digest,
    );
    assert.deepEqual(done("decision/accept/" + change.identity.attempt), {});
    return correctionRequest(
      base,
      goal,
      done("plan").criteria,
      findings().resolution,
      change,
      done("brief/" + number),
      rerun.logHash,
    );
  };
  const developerFeedback = (previous: number) => {
    if (!previous) return findings();
    const brief = done("brief/" + previous);
    if (
      !db.one(
        "SELECT 1 FROM turns WHERE task=? AND key=?",
        task,
        "decision/accept/" + done("patch/" + previous).identity.attempt,
      )
    )
      return brief;
    const request = correction(previous);
    return {
      ...brief,
      ...(request.resolution ? { resolution: request.resolution } : {}),
      instructions: checkedCorrection(
        done("correction/" + previous),
        request.reference,
      ),
    };
  };
  if (w.role === "astra") {
    if (key === "plan") {
      assert(!row.digest && typeof format === "string");
      return assert.deepEqual(packet, {
        action: "plan",
        goal,
        base,
        paths,
        format,
      });
    }
    const decision = (name: string, proposal: object) => {
      assert.equal(key, "decision/" + name);
      assert.deepEqual(packet, {
        action: "decide",
        payload: { task, base, key: name, proposal },
      });
    };
    if (key === "resolution") {
      assert(!active && !row.digest);
      return assert.deepEqual(
        packet,
        resolutionRequest(task, base, goal, done("plan"), done("findings")),
      );
    }
    if (key === "decision/resolve")
      return decision("resolve", {
        goal,
        plan: done("plan"),
        brief: done("findings"),
      });
    if (key.startsWith("decision/grant/")) {
      const slot = key.slice(15);
      const give = (g: ReturnType<typeof grant>) =>
        decision("grant/" + slot, { slot, ...g });
      if (slot === "sol") return give(grant("sol", "evidence"));
      if (/^explore-[012]$/.test(slot)) {
        assert(
          !row.digest && done("plan").investigations[Number(slot.slice(-1))],
        );
        return give(
          grant("flash", "blob:" + hash(JSON.stringify(profile.files))),
        );
      }
      if (/^developer-[123]$/.test(slot)) {
        assert(!active);
        const prior = db.one(
          "SELECT count(*) AS n FROM attempts WHERE task=?",
          task,
        );
        developerFeedback(Number(prior?.n));
        return give(grant("developer", JSON.stringify(paths)));
      }
      assert(
        active &&
          row.digest &&
          ["tester-" + n, "reviewer-" + n, "verify-" + n].includes(slot),
      );
      return give(
        grant(
          slot === "reviewer-" + n ? "reviewer" : "tester",
          String(row.digest),
        ),
      );
    }
    assert(active && row.digest);
    const feedback = done("brief/" + n);
    if (key === "decision/resolve/" + n)
      return decision("resolve/" + n, { identity, feedback });
    const rerun = done("verify/" + n);
    assert(rerun.passed === true);
    assert.deepEqual(rerun.identity, identity);
    if (key === "correction/" + n)
      return assert.deepEqual(packet, correction(n));
    return decision("accept/" + active.id, {
      goal,
      identity,
      feedback,
      verified: rerun.logHash,
    });
  }
  assert(typeof format === "string");
  const plan = done("plan");
  if (w.role === "sol") {
    assert(row.slot === "sol" && row.scope === "evidence");
    if (key === "findings") {
      const reports = plan.investigations.map((_: unknown, i: number) =>
        done("inspect/explore-" + i),
      );
      return assert.deepEqual(packet, {
        action: "consolidate",
        goal,
        reports,
        refs: reports.map((v: unknown) => hash(JSON.stringify(v))),
        format,
      });
    }
    assert(active && key === "brief/" + n);
    const reports = [
      "patch/",
      "test/",
      "tester/report/",
      "reviewer/report/",
    ].map((k) => done(k + n));
    return assert.deepEqual(packet, {
      action: "consolidate",
      goal,
      reports,
      refs: [identity.revision, reports[1].logHash, hash(reports[0].patch)],
      format,
    });
  }
  // The model cannot act on a session whose pod never produced the inputs.
  assert(
    db.one(
      "SELECT 1 FROM leases WHERE task=? AND session=? AND phase='owned' AND uid IS NOT NULL AND expires>?",
      task,
      w.id,
      Date.now(),
    ),
  );
  if (w.role === "flash") {
    assert(key === "inspect/" + row.slot && !row.digest);
    const read = done("read/" + row.slot);
    assert.deepEqual(read.files, profile.files);
    return assert.deepEqual(packet, {
      action: "investigate",
      goal,
      question: plan.investigations[Number(String(row.slot).slice(-1))],
      ...read,
      format,
    });
  }
  assert(active);
  const criteria = plan.criteria;
  if (w.role === "developer") {
    assert(key === "implement/" + n);
    const read = done("load/" + n);
    assert.equal(
      digest(base, read.files),
      row.digest ?? digest(base, profile.files),
    );
    return assert.deepEqual(packet, {
      action: "implement",
      goal,
      criteria,
      feedback: developerFeedback(n - 1),
      files: read.files,
      binding: read.identity,
      format,
    });
  }
  assert(key === w.role + "/report/" + n && row.slot === w.role + "-" + n);
  const { patch } = done("patch/" + n);
  const check = done("test/" + n);
  const common = { action: "assess", goal, criteria, identity, patch, format };
  if (w.role === "tester")
    return assert.deepEqual(packet, {
      ...common,
      check,
      evidence: [check.logHash],
    });
  assert(
    w.role === "reviewer" && done("replay/" + n).patchHash === hash(patch),
  );
  assert.deepEqual(packet, {
    ...common,
    files: done("implement/" + n).files,
    evidence: [hash(patch)],
  });
}
