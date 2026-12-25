import assert from "node:assert/strict";
import type { Case } from "./candidate.js";

export type Arm = "astra-only" | "flash-only" | "hybrid";
export type Observation = {
  domain: "offline" | "live";
  arm: Arm;
  scenario: Case;
  base: string;
  criteria: string;
  attempt: number;
  outcome: "accepted" | "failed" | "blocked";
  checks: string[];
  regressions: string[] | null;
  elapsedMs: number;
  queueMs: number | null;
  retries: number;
  interventions: number;
  models: string[];
  inputTokens: number | null;
  outputTokens: number | null;
  subscription: number | null;
  actualFen: number | null;
  heldFen: number | null;
  peakGB: number | null;
};
// Use a complete matched set. Missing settlement and unsettled exposure
// are not zeroes. Count failed attempts in the numerator.
export function comparison(rows: Observation[]) {
  assert(rows.length && new Set(rows.map((r) => r.domain)).size === 1);
  const arms: Arm[] = ["astra-only", "flash-only", "hybrid"];
  for (const scenario of ["trivial", "bug", "multi"]) {
    const matches = rows.filter((r) => r.scenario === scenario);
    assert.equal(
      new Set(matches.map((r) => JSON.stringify([r.base, r.criteria]))).size,
      1,
    );
    for (const arm of arms) {
      const attempts = matches
        .filter((r) => r.arm === arm)
        .sort((a, b) => a.attempt - b.attempt);
      assert(attempts.length >= 1 && attempts.length <= 9);
      attempts.forEach((r, n) => {
        assert(r.attempt === n + 1 && r.retries === n);
        if (n + 1 < attempts.length) assert(r.outcome === "failed");
        for (const amount of [r.actualFen, r.heldFen])
          assert(
            amount === null || (Number.isSafeInteger(amount) && amount >= 0),
          );
      });
    }
  }
  return arms.map((arm) => {
    const runs = rows.filter((r) => r.arm === arm);
    const accepted = runs.filter((r) => r.outcome === "accepted").length;
    const settled = runs.every((r) => r.actualFen !== null && r.heldFen === 0);
    const fen = runs.reduce((n, r) => n + (r.actualFen ?? 0), 0);
    return {
      arm,
      domain: rows[0].domain,
      accepted,
      attempts: runs.length,
      fenPerAccepted: accepted && settled ? fen / accepted : null,
    };
  });
}
