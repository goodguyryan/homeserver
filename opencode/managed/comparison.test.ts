import assert from "node:assert/strict";
import test from "node:test";
import { comparison, type Observation } from "./comparison.js";
test("matched evaluation includes failed spend, preserves unknowns and rejects mixed evidence", () => {
  const rows: Observation[] = [];
  for (const arm of ["astra-only", "flash-only", "hybrid"] as const)
    for (const scenario of ["trivial", "bug", "multi"] as const) {
      rows.push({
        arm,
        scenario,
        domain: "offline",
        base: "same",
        criteria: scenario,
        attempt: 1,
        outcome: "accepted",
        checks: ["test"],
        regressions: null,
        elapsedMs: 5,
        queueMs: null,
        retries: 0,
        interventions: 0,
        models: ["double"],
        inputTokens: null,
        outputTokens: null,
        subscription: null,
        actualFen: 3,
        heldFen: 0,
        peakGB: null,
      });
    }
  rows.push({ ...rows[0], attempt: 2, retries: 1 });
  rows[0].outcome = "failed";
  assert.equal(comparison(rows)[0].fenPerAccepted, 4);
  const [report] = comparison(rows);
  assert.equal(report.elapsedMs, 20);
  assert.equal(report.retries, 1);
  assert.equal(report.actualFen, 12);
  assert.equal(report.queueMs, null);
  assert.equal(report.subscription, null);
  assert.equal(report.inputTokens, null);
  assert.equal(report.peakGB, null);
  const measured = rows.map((r, i) => ({
    ...r,
    queueMs: i,
    peakGB: i === 1 ? 8 : 4,
  }));
  assert.equal(comparison(measured)[0].queueMs, 12);
  assert.equal(comparison(measured)[0].peakGB, 8);
  for (const bad of [
    { elapsedMs: -1 },
    { peakGB: 21 },
    { queueMs: NaN },
    { checks: [] },
    { regressions: ["broken"] },
    { actualFen: Number.MAX_SAFE_INTEGER },
  ]) {
    assert.throws(() =>
      comparison(rows.map((r, i) => (i === 1 ? { ...r, ...bad } : r))),
    );
  }
  rows[1].heldFen = 1;
  assert.equal(comparison(rows)[0].heldFen, 1);
  assert.equal(comparison(rows)[0].fenPerAccepted, null);
  rows[1].domain = "live";
  assert.throws(() => comparison(rows));
  rows[1].domain = "offline";
  rows[1].base = "other";
  assert.throws(() => comparison(rows));
});
