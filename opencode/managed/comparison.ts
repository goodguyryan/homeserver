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
  const scenarios: Case[] = ["trivial", "bug", "multi"];
  for (const r of rows) {
    assert(arms.includes(r.arm) && scenarios.includes(r.scenario));
    assert(
      ["offline", "live"].includes(r.domain) &&
        ["accepted", "failed", "blocked"].includes(r.outcome),
    );
    assert(
      r.base.trim() &&
        r.criteria.trim() &&
        r.models.length &&
        r.models.every((m) => m.trim()),
    );
    if (r.outcome === "accepted")
      assert(r.checks.length && !r.regressions?.length);
    for (const count of [r.elapsedMs, r.interventions])
      assert(Number.isSafeInteger(count) && count >= 0);
    for (const value of [
      r.queueMs,
      r.peakGB,
      r.inputTokens,
      r.outputTokens,
      r.subscription,
    ])
      assert(value === null || (Number.isSafeInteger(value) && value >= 0));
    assert(r.peakGB === null || r.peakGB <= 20);
  }
  for (const scenario of scenarios) {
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
    const sum = (
      field:
        | "actualFen"
        | "heldFen"
        | "elapsedMs"
        | "queueMs"
        | "inputTokens"
        | "outputTokens"
        | "subscription"
        | "interventions",
    ) => {
      let total = 0;
      for (const r of runs) {
        const n = r[field];
        if (n === null) return null;
        total += n;
        assert(Number.isSafeInteger(total));
      }
      return total;
    };
    const fen = sum("actualFen");
    return {
      arm,
      domain: rows[0].domain,
      accepted,
      attempts: runs.length,
      retries: runs.filter((r) => r.attempt > 1).length,
      interventions: sum("interventions"),
      elapsedMs: sum("elapsedMs"),
      queueMs: sum("queueMs"),
      peakGB: runs.some((r) => r.peakGB === null)
        ? null
        : Math.max(...runs.map((r) => Number(r.peakGB))),
      inputTokens: sum("inputTokens"),
      outputTokens: sum("outputTokens"),
      subscription: sum("subscription"),
      actualFen: fen,
      heldFen: sum("heldFen"),
      fenPerAccepted:
        accepted && settled && fen !== null ? fen / accepted : null,
    };
  });
}
