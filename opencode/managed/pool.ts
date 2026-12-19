import assert from "node:assert/strict";
import type { Role } from "./server.js";

export type Lease = {
  session: string;
  task: string;
  role: Role;
  gb: number;
  name: string;
  generation: string;
  uid: string | null;
  phase: string;
  created: number;
  expires: number;
  skips: number;
  lanes: number;
  trial: number;
};
export const capacity = 20;
// Developers need sibling capacity and headroom for one sequential verifier.
export function demand(rows: Lease[]) {
  const groups = new Set(
    rows
      .filter((r) => r.role === "developer" && r.phase !== "ending")
      .map((r) => r.task),
  );
  let total = 0;
  for (const r of rows) {
    assert(r.gb === 2 || r.gb === 4);
    total += r.gb;
  }
  for (const task of groups) {
    const group = rows.filter((r) => r.task === task && r.phase !== "ending");
    const lanes = group.find((r) => r.role === "developer")!.lanes;
    assert(lanes >= 1 && lanes <= 3);
    total +=
      Math.max(0, lanes - group.filter((r) => r.role === "developer").length) *
      4;
    if (!group.some((r) => r.role === "tester" || r.role === "reviewer"))
      total += 2;
  }
  return total;
}
export function next(active: Lease[], queue: Lease[]) {
  const fits = (r: Lease) =>
    demand([...active, r]) <= capacity &&
    (!r.trial ||
      active.filter((x) => x.trial).reduce((n, x) => n + x.gb, 0) + r.gb <= 4);
  const prerequisite = queue.find(
    (r) =>
      fits(r) &&
      ["tester", "reviewer", "developer"].includes(r.role) &&
      active.some((x) => x.task === r.task && x.role === "developer"),
  );
  if (prerequisite) return { lease: prerequisite };
  const first = queue[0];
  if (!first) return;
  if (fits(first)) return { lease: first };
  if (first.skips < 1) {
    const lease = queue.slice(1).find(fits);
    if (lease) return { lease, skipped: first };
  }
}
