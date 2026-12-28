import assert from "node:assert/strict";
import { hash } from "./project.js";

// The resolution is a separate Astra turn. A refusal never acts as a grant.
export function resolutionRequest(
  task: string,
  base: string,
  goal: string,
  plan: object,
  brief: { disagreement: string },
) {
  assert(brief.disagreement && brief.disagreement !== "none");
  const context = { task, base, goal, plan, brief };
  return {
    action: "resolve",
    ...context,
    reference: hash(JSON.stringify(context)),
    format:
      "Resolve the reported disagreement against the owner's requirements. Return JSON {reference:copy the reference,decision:'proceed' or 'stop',resolution:string under 512 bytes}. State the interpretation and rationale, without code. Stop if unresolved, unsafe or beyond scope. This is not a worker grant.",
  };
}
export function checkedResolution(value: unknown, reference: string) {
  assert(value && typeof value === "object");
  assert.deepEqual(Object.keys(value).sort(), [
    "decision",
    "reference",
    "resolution",
  ]);
  const v = value as Record<string, unknown>;
  assert(
    v.reference === reference && v.decision === "proceed",
    "Astra did not resolve the disagreement",
  );
  assert(
    typeof v.resolution === "string" &&
      v.resolution.trim() &&
      Buffer.byteLength(v.resolution) <= 512 &&
      !/[\0\uFFFD]/.test(v.resolution),
  );
  return v.resolution;
}
