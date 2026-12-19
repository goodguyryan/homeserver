import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Request, Answer } from "./server.js";
export const files = ["README.md", "config.json"];
export const findings = [
  { cite: "README.md:3", port: 8142 },
  { cite: "config.json:2", port: 9073 },
];
export const brief = {
  findings,
  conflict: true,
  uncertain: "effective port unknown",
};
export function validateBrief(raw: string) {
  assert(Buffer.byteLength(raw) <= 256);
  assert.deepEqual(JSON.parse(raw), brief);
  return brief;
}
export function fixture(directory: string) {
  const marks = [randomUUID(), randomUUID()];
  const data = [
    "# Service\n\nPort 8142 " + marks[0] + "\n",
    '{\n"port":9073,"marker":"' + marks[1] + '"\n}\n',
  ];
  files.forEach((file, i) => writeFileSync(join(directory, file), data[i]));
  return {
    marks,
    check: () =>
      files.forEach((file, i) =>
        assert.equal(readFileSync(join(directory, file), "utf8"), data[i]),
      ),
  };
}
// Only emit a marker actually returned by the OpenCode read tool.
export async function explore(b: Request, index: number): Promise<Answer> {
  const tool = b.messages?.filter((m: any) => m.role === "tool").at(-1);
  if (!tool) return { tool: "read", args: { path: files[index] } };
  const marker = JSON.stringify((tool as { content: string }).content).match(
    /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/,
  )?.[0];
  assert(
    marker && JSON.stringify(tool).includes(String(findings[index].port)),
    JSON.stringify(tool).slice(-500),
  );
  if (index) await new Promise((ok) => setTimeout(ok, 150));
  return JSON.stringify({ ...findings[index], marker });
}
