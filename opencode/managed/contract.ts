import assert from "node:assert/strict";
import { hash } from "./project.js";
import { operate } from "./operation.js";
import { replaceLiteral } from "./repository.js";
import { validate } from "./gates.js";
import type { Role } from "./server.js";
import type { IncomingMessage } from "node:http";
import { workspace, digest, canaryFile } from "./candidate.js";
import { Explorer, generation, checkReport, sources } from "./explorer.js";
import { changeStep, verifyStep } from "./changeWorker.js";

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
  if (p.action === "change") {
    assert(
      a.prompt.startsWith("P2:") &&
        a.binding.input === inputDigest(a.prompt, 0),
    );
    verifyStep(a.binding, p, v);
    return;
  }
  if (p.action === "search") {
    const b = a.binding;
    assert(b.role === "flash" && b.generation === generation(b, p.input));
    if (b.sequence === 3) {
      assert.deepEqual(v, { report: JSON.parse(p.answer) });
      checkReport(
        v.report,
        Object.entries(sources(p.input)).flatMap(([name, code]) =>
          code
            .trimEnd()
            .split("\n")
            .map((line, i) => name + ":" + (i + 1) + " " + line),
        ),
      );
    } else {
      assert(
        [1, 2].includes(b.sequence) &&
          typeof v.ask === "string" &&
          Buffer.byteLength(v.ask) <= (p.input.tree ? 32768 : 4096),
      );
      assert.equal(JSON.parse(v.ask).question, p.input.question);
    }
    return;
  }
  if (p.action === "workspace") {
    assert.deepEqual(v.identity, p.identity);
    assert.equal(p.identity.task, a.binding.task);
    assert.equal(p.identity.attempt, a.binding.attempt);
    assert.equal(p.identity.revision, digest(a.binding.base, p.files));
    switch (a.binding.role) {
      case "flash":
        assert.deepEqual(v.files, p.files);
        break;
      case "developer":
        if (p.operation === "load") {
          assert.deepEqual(v.files, p.files);
          break;
        }
        assert(
          typeof v.patch === "string" &&
            v.patch &&
            Buffer.byteLength(v.patch) <= 65536,
        );
        break;
      case "tester":
        assert(
          typeof v.passed === "boolean" &&
            (!v.passed || v.exit === 0) &&
            /^[a-f0-9]{64}$/.test(v.logHash),
        );
        break;
      case "reviewer":
        assert.equal(v.patchHash, hash(p.patch));
        break;
      default:
        throw Error("unassigned role");
    }
    return;
  }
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

// The controller commits the approved inputs into the immutable pod generation.
// The worker can verify them locally without reading state or holding credentials.
export function projectGeneration(
  task: string,
  session: string,
  role: string,
  base: string,
  packet: object,
) {
  const p = packet as import("./candidate.js").Workspace;
  assert(/^[a-f0-9]{40}$/.test(base) && !p.scenario);
  if (role === "tester") assert(p.test && p.check);
  else assert(p.test === undefined && p.check === undefined);
  return (
    "p-" +
    hash(
      JSON.stringify([task, session, role, base, p.original, p.test, p.check]),
    ).slice(0, 58)
  );
}
// A pod owns one session. A repeat reads the same promise even while execution is in flight.
export class Session {
  private explorer?: Explorer;
  private active?: Binding;
  private result?: Promise<Receipt>;
  constructor(
    readonly dir: string,
    readonly uid: string,
    readonly generation: string,
    readonly role: string,
    private readonly cache?: string,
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
    const packet = JSON.parse(prompt.slice(3));
    if (b.generation.startsWith("c-")) {
      assert(
        this.cache &&
          packet.action === "change" &&
          prompt.startsWith("P2:") &&
          !badReviews,
      );
      const cache = this.cache;
      return (this.result = Promise.resolve().then(() => {
        const text = JSON.stringify(changeStep(b, packet, this.dir, cache));
        return {
          binding: b,
          status: "done" as const,
          output: hash(text),
          text,
        };
      }));
    }
    assert(packet.action !== "change");
    if (b.generation.startsWith("n-")) {
      assert(
        packet.action === "search" &&
          prompt.startsWith("P2:") &&
          b.generation === generation(b, packet.input),
      );
      this.explorer ??= new Explorer(this.dir, packet.input);
      const text = JSON.stringify(this.explorer.step(b, packet.answer));
      return (this.result = Promise.resolve({
        binding: b,
        status: "done",
        output: hash(text),
        text,
      }));
    }
    assert(packet.action !== "search");
    if (packet.action === "workspace") {
      assert(
        ((b.generation.startsWith("p-") &&
          b.generation ===
            projectGeneration(b.task, b.session, b.role, b.base, packet)) ||
          (b.role === "flash" && canaryFile(b.base, packet.files))) &&
          prompt.startsWith("P2:") &&
          packet.identity.task === b.task &&
          packet.identity.attempt === b.attempt,
      );
      const text = JSON.stringify(workspace(this.dir, b.role, b.base, packet));
      return (this.result = Promise.resolve({
        binding: b,
        status: "done",
        output: hash(text),
        text,
      }));
    }
    assert(!b.generation.startsWith("p-"));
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
