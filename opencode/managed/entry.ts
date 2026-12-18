import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { copyFileSync, mkdirSync } from "node:fs";
import { model, startServer } from "./server.js";
import { Store, uid } from "./control.js";
import { Local, type Site } from "./runner.js";
import { git } from "./project.js";
import { repository } from "./repository.js";
import { manage } from "./workflow.js";

export function localServer(
  root: string,
  script: Parameters<typeof startServer>[1],
) {
  mkdirSync("out", { recursive: true });
  return startServer(root, script, 10000, resolve("out", "offline-fen.db"));
}
export async function openSession(site: Site, effort = "high") {
  const s = await site.api.session.create({
    location: site.managed,
    agent: "astra",
    model: model("astra", effort),
    title: "Managed offline change",
  });
  return s.id;
}

// Only a completed user turn in the dedicated root can enter the workflow.
// Neither assistant text, synthetic reports nor the relay is an input channel.
export async function dispatch(
  root: string,
  site: Site,
  sessionID: string,
  repo: string,
  files: string[],
) {
  const q = { sessionID };
  const history = await site.api.session.context(q);
  const requests = history.filter(
    (m) => m.type === "user" && m.text.startsWith("Manage "),
  );
  if (!requests.length) return { state: "ordinary" as const };
  assert.equal(requests.length, 1, "one change per session");
  const message = requests[0];
  assert(
    message.type === "user" &&
      !message.files?.length &&
      !message.agents?.length &&
      !message.skills?.length,
  );
  const tail = history.slice(history.indexOf(message) + 1);
  const answer = tail.find((m) => m.type === "assistant");
  const idle = tail.find((m) => m.type === "idle");
  if (!idle) return { state: "waiting" as const };
  const current = await site.api.session.get(q);
  const effort = current.model?.variant;
  assert(
    effort &&
      resolve(current.location.directory) === resolve(site.managed.directory),
    "wrong managed location or effort",
  );
  const runner = new Local(site);
  const w = { id: sessionID, role: "astra" as const, effort };
  await runner.status(w);
  assert(
    idle.outcome === "succeeded" &&
      answer?.agent === "astra" &&
      answer.finish === "stop" &&
      answer.model.variant === effort &&
      answer.model.providerID === "openai" &&
      answer.model.id === model("astra").id,
    "Astra unavailable",
  );
  const work = repository(root, repo, files, message.text);
  const db = new Store(join(root, "tasks.db"));
  try {
    db.db.exec(
      "CREATE TABLE IF NOT EXISTS admission(id INTEGER PRIMARY KEY CHECK(id=1),session TEXT,message TEXT,task TEXT,notice TEXT)",
    );
    db.run(
      "INSERT OR IGNORE INTO admission VALUES(1,?,?,?,NULL)",
      sessionID,
      message.id,
      work.task,
    );
    const row = db.one("SELECT * FROM admission")!;
    assert(
      row.session === sessionID &&
        row.message === message.id &&
        row.task === work.task,
      "admission collision",
    );
    const result = await manage(
      root,
      site,
      message.text,
      effort,
      runner,
      work,
      sessionID,
    );
    if (result.state === "accepted") {
      const id = uid("msg");
      if (
        db.run("UPDATE admission SET notice=? WHERE notice IS NULL", id).changes
      ) {
        await runner.followUp(
          w,
          id,
          "P2:" + JSON.stringify({ action: "complete", digest: result.digest }),
        );
        await runner.result(w, id);
      }
    }
    return result;
  } finally {
    db.db.close();
  }
}

export function exportCandidate(
  root: string,
  digest: string,
  output = resolve("out"),
) {
  assert(/^[0-9a-f]{64}$/.test(digest));
  const source = join(root, "source");
  git(source, "apply", "--check", join(root, "candidate.diff"));
  const out = join(output, digest);
  mkdirSync(out, { recursive: true });
  for (const file of ["candidate.diff", "PR.md"])
    copyFileSync(join(root, file), join(out, file));
  return out;
}
