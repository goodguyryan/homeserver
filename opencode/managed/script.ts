import { explore, findings, brief, files } from "./routing.js";
import { format, hash } from "./project.js";
import type { Request, Answer } from "./server.js";
import { model } from "./server.js";
import assert from "node:assert/strict";
// Decode the latest user packet from the actual wire format.
export function packet(b: Request) {
  const user = (b.input ?? b.messages ?? [])
    .filter((m: any) => m.role === "user")
    .at(-1) as { content: string | { text: string }[] };
  const text =
    typeof user.content === "string"
      ? user.content
      : user.content.map((c) => c.text).join("");
  if (!text.startsWith("P2:")) return { action: "chat", text };
  return JSON.parse(text.slice(3));
}
export function script(b: Request): Answer | Promise<Answer> {
  const p = packet(b);
  if (p.action === "decide") {
    assert.equal(b.model, model("astra").id);
    return JSON.stringify({ approve: p.payload });
  }
  return "ack";
}

export type Scenario = {
  badEdits?: number;
  badReviews?: number;
  exception?: boolean;
  compete?: boolean;
  third?: boolean;
};
export function provider(mode: Scenario = {}) {
  return async (b: Request): Promise<Answer> => {
    const p = packet(b);
    switch (p.action) {
      case "chat":
        return p.text.startsWith("Manage ")
          ? "Received. The local controller will validate your request."
          : "Offline session. Start an approved edit with Manage.";
      case "complete":
        return (
          "Candidate " +
          p.digest +
          " passed independent checks. Human review is required."
        );
      case "inspect": {
        const i = p.text.indexOf(p.edit.find);
        assert(i >= 0 && p.text.lastIndexOf(p.edit.find) === i);
        return JSON.stringify({
          fact: {
            cite: p.edit.file + ":" + p.text.slice(0, i).split("\n").length,
            digest: hash(p.text),
          },
          excerpt: p.text.slice(i, i + p.edit.find.length),
          focus: p.focus,
        });
      }
      case "summarise":
        return JSON.stringify({
          citations: p.reports.map(
            (r: { fact: { cite: string } }) => r.fact.cite,
          ),
          uncertain: "runtime effects unverified",
        });
      case "explore":
        return explore(b, p.index);
      case "brief": {
        const facts = p.reports.map((s: string) => JSON.parse(s));
        findings.forEach((f, i) =>
          assert(
            facts[i].cite === f.cite &&
              facts[i].port === f.port &&
              facts[i].marker,
          ),
        );
        return JSON.stringify({
          ...brief,
          findings: facts
            .slice(0, 2)
            .map(({ cite, port }: (typeof findings)[number]) => ({
              cite,
              port,
            })),
        });
      }
      case "plan":
        return JSON.stringify({
          compete: !!mode.compete,
          explorers: mode.third ? 3 : 2,
        });
      case "integrate":
        return JSON.stringify({ owners: p.owners });
      case "choose":
        return JSON.stringify({ pick: p.candidates.at(-1) });
      case "edit":
        if (p.replacement) return JSON.stringify(p.replacement);
        return JSON.stringify({
          file: p.file,
          port:
            p.number > 0 && p.number <= (mode.badEdits ?? 0) ? 1234 : p.port,
        });
      case "exception":
        return JSON.stringify({ allow: !!mode.exception });
      case "test":
        return JSON.stringify({ command: p.command });
      case "review": {
        const ok =
          p.round > (mode.badReviews ?? 0) &&
          (p.edits
            ? p.edits.every(
                (
                  e: { file: string; find: string; replace: string },
                  i: number,
                ) => {
                  const before: string = p.original[i],
                    index = before.indexOf(e.find);
                  return (
                    index >= 0 &&
                    p.contents[i] ===
                      before.slice(0, index) +
                        e.replace +
                        before.slice(index + e.find.length) &&
                    p.diff.includes("b/" + e.file)
                  );
                },
              )
            : files.every(
                (f, i) =>
                  p.contents[i] ===
                  format(f, p.targets.includes(f) ? p.port : findings[i].port),
              ));
        return JSON.stringify({
          ...p.identity,
          outcome: ok ? "pass" : "fail",
          evidence: [p.diffHash],
          issues: ok ? [] : ["Check requested changes against the candidate"],
          next: ok ? "accept" : "revise",
        });
      }
      case "feedback":
        return JSON.stringify({
          feedback: "Correct " + p.file + ". " + p.issues.join(", "),
        });
      default:
        return script(b);
    }
  };
}
