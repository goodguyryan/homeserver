import assert from "node:assert/strict";
import type { NativeChange, Turn } from "./nativeChange.js";
import type { Snapshot } from "./snapshot.js";
import { keepLocal } from "./buildTree.js";

function lines(text: string | null) {
  if (!text) return [];
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}
function block(prefix: string, rows: string[]) {
  return rows
    .map(
      (line) =>
        prefix +
        line +
        (line.endsWith("\n") ? "" : "\n\\ No newline at end of file\n"),
    )
    .join("");
}

// Full-file hunks avoid invoking any repository diff driver. Never display a
// truncated patch as the candidate a user is being asked to keep.
export function review(c: NativeChange) {
  const { edits, digest, reason, brief } = c.accepted();
  const files = edits.map((e) => e.path);
  const diff = edits
    .map(({ path, before, after }) => {
      const a = lines(before === null ? null : c.baseTree.files[path]),
        b = lines(after);
      const mode =
        before === null
          ? "new file mode 100644\n"
          : after === null
            ? "deleted file mode 100644\n"
            : "";
      const header = "diff --git a/" + path + " b/" + path + "\n" + mode;
      if (!a.length && !b.length) return header;
      return (
        header +
        "--- " +
        (before === null ? "/dev/null" : "a/" + path) +
        "\n+++ " +
        (after === null ? "/dev/null" : "b/" + path) +
        "\n" +
        "@@ -" +
        (a.length ? 1 : 0) +
        "," +
        a.length +
        " +" +
        (b.length ? 1 : 0) +
        "," +
        b.length +
        " @@\n" +
        block("-", a) +
        block("+", b)
      );
    })
    .join("");
  assert(Buffer.byteLength(diff) <= 128 * 1024, "Diff exceeds review limit");
  const rows = c.store.all(
    "SELECT role,result FROM verdicts WHERE task=? AND digest=? AND attempt=(SELECT attempt FROM change_decision WHERE task=? AND action='accept') ORDER BY role",
    c.task,
    digest,
    c.task,
  );
  assert.deepEqual(
    rows.map((x) => x.role),
    ["reviewer", "tester"],
  );
  const checks = rows.map((x) => ({
    role: x.role,
    ...JSON.parse(String(x.result)),
  }));
  assert(checks.every((x) => x.revision === digest && x.outcome === "pass"));
  const limitations =
    "Checked committed inputs with the pinned TypeScript cache. Local modifications and untracked files were excluded. No publication or deployment.";
  const draft = [
    "# " + brief.summary,
    "Base " + c.turn.revision,
    "Candidate " + digest,
    reason,
    "Files changed\n" + files.map((f) => "- " + f).join("\n"),
    "Typecheck, build, tests and review passed on this digest.",
    "Sol reported " + brief.dissent,
    limitations,
  ].join("\n\n");
  return { files, diff, checks, limitations, draft, digest };
}

// The native adapter supplies the actual current user message and authority
// from the session, never a model-generated tool argument.
export function keepReviewed(
  c: NativeChange,
  repo: string,
  source: Snapshot,
  request: { turn: Turn; text: string; digest: string },
  live: () => Turn,
) {
  const { digest } = review(c);
  const { edits } = c.accepted();
  const { turn } = request;
  assert.equal(request.digest, digest);
  assert(turn.message && turn.message !== c.turn.message);
  assert.deepEqual(turn, { ...c.turn, message: turn.message });
  assert(
    source.revision === turn.revision && source.repository === turn.project,
  );
  const match =
    /^(?:please )?keep (?:it|this|the (?:verified |revised )?(?:change|candidate)) (?:on|in) (?:a |a new |a separate )?(?:local )?branch(?: (candidate-[a-z0-9-]{1,60}))?[.!]?$/i.exec(
      request.text.trim(),
    );
  assert(match, "Explicit keep request required");
  const branch = match[1] ?? "candidate-" + digest.slice(0, 12);
  const commit = keepLocal(repo, source, edits, branch, digest, () => {
    assert.deepEqual(live(), turn, "Keep authorization expired");
    assert.equal(c.accepted().digest, digest);
  });
  return { branch, commit, digest };
}
