import assert from "node:assert/strict";
import { hash } from "./project.js";
import { operate } from "./operation.js";
import { replaceLiteral } from "./repository.js";
import { validate } from "./gates.js";
import type { Role } from "./server.js";
import type { IncomingMessage } from "node:http";

export type Binding = {
  version: 1;
  task: string;
  base: string;
  grant: string;
  session: string;
  role: Role;
  gb: number;
  attempt: string;
  dispatch: string;
  generation: string;
  input: string;
  expires: number;
  uid: string;
  sequence: number;
};
export type Assignment = {
  binding: Binding;
  prompt: string;
  badReviews: number;
};
export type Receipt = {
  binding: Binding;
  status: "done";
  output: string;
  text: string;
};
export const limit = 768 * 1024;
export async function body(req: IncomingMessage, max = limit) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    assert(size <= max);
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
export function verifyReceipt(a: Assignment, r: Receipt) {
  assert.deepEqual(Object.keys(r).sort(), [
    "binding",
    "output",
    "status",
    "text",
  ]);
  assert.deepEqual(r.binding, a.binding, "stale or foreign assignment");
  assert(
    r.status === "done" &&
      typeof r.text === "string" &&
      Buffer.byteLength(r.text) <= 160 * 1024 &&
      hash(r.text) === r.output,
    "bad output",
  );
  const p = JSON.parse(a.prompt.slice(3)),
    v = JSON.parse(r.text);
  switch (a.binding.role) {
    case "developer":
      assert.deepEqual(Object.keys(v).sort(), ["content", "file"]);
      assert(
        v.file === p.file &&
          typeof v.content === "string" &&
          Buffer.byteLength(v.content) <= 32768,
      );
      assert(
        v.content === replaceLiteral(p.original, p.replacement),
        "unexpected candidate bytes",
      );
      break;
    case "tester":
      assert.deepEqual(Object.keys(v).sort(), ["failed", "identity", "passed"]);
      assert.deepEqual(v.identity, p.identity);
      assert(
        Array.isArray(v.failed) &&
          v.failed.every((f: unknown) =>
            p.edits.some((e: { file: string }) => f === e.file),
          ) &&
          v.passed === (v.failed.length === 0),
      );
      break;
    case "reviewer":
      assert.deepEqual(
        { task: v.task, revision: v.revision, attempt: v.attempt },
        p.identity,
      );
      assert.deepEqual(v.evidence, [p.diffHash]);
      validate(v, a.binding.task, a.binding.attempt, p.identity.revision, [
        p.diffHash,
      ]);
      break;
    case "flash":
      assert.equal(v.fact.digest, hash(p.text));
      assert.equal(v.excerpt, p.edit.find);
      break;
    default:
      throw Error("unassigned role");
  }
}
export function inputDigest(prompt: string, badReviews: number) {
  return hash(JSON.stringify({ prompt, badReviews }));
}

// A pod owns one session. A repeat reads the same promise even while execution is in flight.
export class Session {
  private active?: Binding;
  private result?: Promise<Receipt>;
  constructor(
    readonly dir: string,
    readonly uid: string,
    readonly generation: string,
    readonly role: string,
  ) {}
  run(a: Assignment) {
    const { binding: b, prompt, badReviews } = a;
    assert(
      b.version === 1 &&
        b.uid === this.uid &&
        b.generation === this.generation &&
        b.role === this.role &&
        b.expires > Date.now(),
    );
    assert(
      b.input === inputDigest(prompt, badReviews) &&
        [0, 3].includes(badReviews),
    );
    if (this.active) {
      if (b.sequence === this.active.sequence) {
        assert.deepEqual(b, this.active);
        return this.result!;
      }
      assert.deepEqual(
        { ...b, input: "", attempt: "", dispatch: "", sequence: 0 },
        { ...this.active, input: "", attempt: "", dispatch: "", sequence: 0 },
      );
      assert(b.sequence === this.active.sequence + 1);
    } else assert(b.sequence === 1);
    this.active = b;
    return (this.result = operate(this.dir, b.role, b.base, prompt, {
      badReviews,
    }).then((text) => ({
      binding: b,
      status: "done" as const,
      output: hash(text),
      text,
    })));
  }
}
