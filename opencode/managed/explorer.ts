import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hash } from "./project.js";
import type { Binding } from "./contract.js";

// A closed, synthetic repository. Neither a request nor a model supplies paths or code.
export function sample(port: number) {
  assert(Number.isInteger(port) && port >= 10000 && port <= 59999);
  return {
    "main.mjs":
      'import { port } from "./config.mjs";\nimport { createServer } from "node:http";\ncreateServer().listen(port(process.env.PORT));\n',
    "config.mjs": `export function port(raw) {\n  const fallback = ${port};\n  const value = parseInt(raw, 10);\n  return value >= 1 && value <= 65535 ? value : fallback;\n}\n`,
  };
}
export type Search = { question: string; port: number };
export function generation(
  b: Pick<Binding, "session" | "task" | "grant">,
  input: Search,
) {
  return (
    "n-" +
    hash(JSON.stringify([b.session, b.task, b.grant, input])).slice(0, 58)
  );
}
export function checkQuestions(q: string[]) {
  assert(
    Array.isArray(q) &&
      [2, 3].includes(q.length) &&
      q.every(
        (x) =>
          typeof x === "string" && x.trim().length >= 10 && x.length <= 400,
      ),
  );
  assert.equal(
    new Set(q.map((x) => x.toLowerCase().replace(/[^a-z0-9]/g, ""))).size,
    q.length,
  );
}
export type Report = { finding: string; citations: string[] };
export function checkReport(r: Report, lines: string[]) {
  assert.deepEqual(Object.keys(r).sort(), ["citations", "finding"]);
  assert(
    typeof r.finding === "string" &&
      r.finding.trim() &&
      r.finding.length <= 1500,
  );
  assert(
    Array.isArray(r.citations) &&
      r.citations.length > 0 &&
      r.citations.length <= 8 &&
      r.citations.every((c) => lines.some((l) => l.startsWith(c + " "))),
  );
}
// The pod holds the search state. Each model yield travels over the existing
// inbound runner connection. Only the sender can make outbound requests.
export class Explorer {
  private lines: string[] = [];
  constructor(
    private dir: string,
    private input: Search,
  ) {}
  step(b: Binding, answer?: string) {
    const { question, port } = this.input;
    const files = sample(port);
    assert(
      b.generation === generation(b, this.input) &&
        b.role === "flash" &&
        b.gb === 2 &&
        b.base === hash(JSON.stringify(files)),
    );
    if (b.sequence === 1) {
      assert(answer === undefined);
      for (const [name, code] of Object.entries(files))
        writeFileSync(join(this.dir, name), code, { flag: "wx" });
      return {
        ask: JSON.stringify({
          question,
          files: Object.keys(files),
          instruction:
            'Choose a literal substring to search for the assignment, for example "port" or "listen". Return JSON {"search":"port"}.',
        }),
      };
    }
    assert(answer && answer.length <= 16384);
    const result = JSON.parse(answer);
    if (b.sequence === 2) {
      assert.deepEqual(Object.keys(result), ["search"]);
      const term = result.search;
      assert(
        typeof term === "string" &&
          term.trim() &&
          term.length <= 60 &&
          !/[\r\n]/.test(term),
      );
      const matches: string[] = [];
      for (const name of Object.keys(files)) {
        const lines = readFileSync(join(this.dir, name), "utf8")
          .trimEnd()
          .split("\n");
        const rows = lines.map((x, i) => name + ":" + (i + 1) + " " + x);
        const hits = rows.filter((_, i) =>
          lines[i].toLowerCase().includes(term.toLowerCase()),
        );
        if (hits.length) {
          matches.push(...hits);
          this.lines.push(...rows);
        }
      }
      // A miss is evidence too. Read both short modules to check aliases.
      if (!matches.length)
        for (const name of Object.keys(files))
          this.lines.push(
            ...readFileSync(join(this.dir, name), "utf8")
              .trimEnd()
              .split("\n")
              .map((x, i) => name + ":" + (i + 1) + " " + x),
          );
      return {
        ask: JSON.stringify({
          question,
          term,
          matches,
          context: this.lines,
          instruction:
            'Answer only your question with the exact numbers, an example if relevant and supporting line references. Return JSON {"finding":"...","citations":["config.mjs:2"]}. Use only file:line strings seen in context.',
        }),
      };
    }
    assert.equal(b.sequence, 3);
    checkReport(result, this.lines);
    return { report: result as Report };
  }
}
