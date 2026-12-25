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
  rows[1].heldFen = 1;
  assert.equal(comparison(rows)[0].fenPerAccepted, null);
  rows[1].domain = "live";
  assert.throws(() => comparison(rows));
  rows[1].domain = "offline";
  rows[1].base = "other";
  assert.throws(() => comparison(rows));
});
