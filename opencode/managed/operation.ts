import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync, mkdtempSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  approved,
  parseEdits,
  replaceLiteral,
  checkSelected,
  type Edit,
} from "./repository.js";
import { read, hash } from "./project.js";
import { model, type Role } from "./server.js";
import { provider, type Scenario } from "./script.js";

export async function scripted(
  role: Role,
  prompt: string,
  mode: Scenario = {},
) {
  const answer = await provider(mode)({
    model: model(role).id,
    messages: [{ role: "user", content: prompt }],
  });
  assert(typeof answer === "string");
  return answer;
}
function materialize(dir: string, file: string, content: string) {
  const path = join(dir, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, { flag: "wx" });
  return read(dir, file, [file]);
}
function original(text: string) {
  assert(
    typeof text === "string" &&
      Buffer.byteLength(text) > 0 &&
      Buffer.byteLength(text) <= 16384 &&
      !/[\0\uFFFD]/.test(text),
  );
  return text;
}

export async function operate(
  dir: string,
  role: Role,
  base: string,
  prompt: string,
  mode: Scenario = {},
) {
  assert(prompt.startsWith("P2:"));
  const p = JSON.parse(prompt.slice(3));
  if (role === "developer") {
    assert(p.action === "edit");
    const files = approved([p.file]);
    const [edit] = parseEdits(
      "Manage " + JSON.stringify({ edits: [p.replacement] }),
      files,
    );
    const path = join(dir, p.file);
    const fresh = !existsSync(path);
    if (fresh) materialize(dir, p.file, original(p.original));
    const before = read(dir, p.file, files);
    assert(before === (fresh ? p.original : p.previous), "workspace drift");
    const change = JSON.parse(await scripted(role, prompt, mode));
    assert.deepEqual(change, edit);
    writeFileSync(path, replaceLiteral(original(p.original), edit));
    return JSON.stringify({ file: p.file, content: read(dir, p.file, files) });
  }
  if (role === "flash") {
    assert(p.action === "inspect");
    approved([p.edit.file]);
    original(p.text);
    return scripted(role, prompt, mode);
  }
  assert(
    (role === "tester" &&
      p.action === "test" &&
      p.command === "check-selected") ||
      (role === "reviewer" && p.action === "review"),
  );
  const files = approved(p.edits.map((e: Edit) => e.file));
  const edits = parseEdits(
    "Manage " + JSON.stringify({ edits: p.edits }),
    files,
  );
  const workspace = role === "tester" ? mkdtempSync(join(dir, "check-")) : dir;
  const contents = files.map((file, i) =>
    role === "tester"
      ? materialize(workspace, file, p.contents[i])
      : p.contents[i],
  );
  assert.equal(
    hash(JSON.stringify({ revision: base, diff: p.diff, contents })),
    p.identity.revision,
  );
  const expected = edits.map((e, i) =>
    replaceLiteral(original(p.original[i]), e),
  );
  if (role === "reviewer") {
    assert.equal(p.diffHash, hash(p.diff));
    return scripted(role, prompt, mode);
  }
  const { command } = JSON.parse(await scripted(role, prompt, mode));
  return JSON.stringify({
    identity: p.identity,
    ...checkSelected(workspace, command, files, expected),
  });
}
