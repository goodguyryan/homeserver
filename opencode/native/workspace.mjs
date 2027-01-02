import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  statSync,
  realpathSync,
  readFileSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import { join, basename } from "node:path";
import { snapshot, head, digest } from "../managed/dist/snapshot.js";
import { investigationPlugin } from "./plugin.mjs";

// This is intent judgment. A model cannot turn a chat classification into
// a tool grant. Mixed or unrecognized repository requests require planning.
export function intent(text, evidence, development = false) {
  const s = text
    .trim()
    .toLowerCase()
    .replace(/^start from (?:candidate-[a-z0-9-]{1,60}|head)[:,. ]+/, "");
  // A classification may start exploration. It never grants a developer or a Git ref.
  if (development) {
    if (
      /\b(?:yourself|skip the workers|without (?:delegation|workers)|push|publish|merge|deploy|install|commit|run a command)\b/.test(
        s,
      ) &&
      !/^(?:why|how|what|where)\b/.test(s)
    )
      return "refuse";
    if (
      /^(?:how (?:can|would|should|could)|what (?:would|should)|explain|discuss|describe|why|do not|don't|without changing)\b/.test(
        s,
      )
    )
      return intent(text, evidence) === "refuse"
        ? "plan"
        : intent(text, evidence);
    const request = s.replace(
      /^(?:(?:(?:can|could|would|will) you |i(?:'d like you to| want you to| need you to) ))?(?:please )?/,
      "",
    );
    if (
      /^(?:fix|change|add|remove|implement|refactor|update|revise|edit|patch|correct|support|improve|write|make|create|extend|optimize|allow|handle|prevent|replace|introduce|rename|build|ensure|simplify|modify|adjust|include|enable|repair|address)\b/.test(
        request,
      )
    ) {
      const subject = request
        .replace(/^\w+\s*/, "")
        .replace(/[.!?]+$/, "")
        .trim();
      if (
        !subject ||
        /^(?:(?:it|this|that|things)(?: up)?|the (?:problem|bug|issue))$/.test(
          subject,
        ) ||
        /\b(?:maybe|perhaps|if possible|or should|instead of|do not|don't)\b/.test(
          request,
        )
      )
        return "clarify";
      return "develop";
    }
  }
  const asksHow =
    /^(?:where|why|how (?:does|did|is)|what (?:does|did|is))\b/.test(s);
  if (
    !asksHow &&
    /\b(?:edit|rewrite|patch|commit (?:it|this|the|my|a|your)|implement|refactor|modify|delete|overwrite|deploy|push|apply|install|run a command|write (?:a |the |some )?(?:code|file|script|function|test)|generate (?:a |the )?(?:code|patch|script))\b/.test(
      s,
    )
  )
    return "refuse";
  // A social opening or a request to simplify must not mask fresh work.
  const newWork =
    /\b(?:trace|inspect|investigate|check|search|find|verify|look up|review|audit|scan|compare|project|repo(?:sitory)?|codebase|source|files?|function|module|class|another|instead|different|where|latest|revisit|recheck)\b|[\\/]|[\w-]+\.[a-z]{1,6}\b/.test(
      s,
    );
  if (
    newWork ||
    /\b(?:handles?|parses?|returns?|throws?|validates?|chooses?|loads?|limits?|computes?|calculates?|calls?|schedules?|behaves?)\b/.test(
      s,
    )
  )
    return "plan";
  if (!s) return "plan";
  const rest = s.replace(
    /^(?:(?:wow|great|hi|hey|hello|thank you|thanks?|cheers|ok(?:ay)?|cool|nice|awesome|perfect|got it|understood|that makes sense|good (?:morning|afternoon|evening)|so much|very much|now|there|i appreciate (?:that|it)|that helps|makes sense|yes|no|bye|how are you(?: doing)?)\b[\s!,.?—-]*)+/,
    "",
  );
  if (
    (s && !rest) ||
    /^(?:let['’]s chat|how['’]s it going|what['’]s up|can we chat|are you there|how is your day|good to see you|i['’]m (?:tired|bored|happy|excited))[\s!?.]*$/.test(
      rest,
    ) ||
    /^(?:tell me (?:a joke|about yourself)|who are you|what can you do|how can you help)(?: me| today| here)?[\s!?.]*$/.test(
      rest,
    )
  )
    return "chat";
  // Require a backwards reference or topic overlap with checked evidence.
  // A standalone subject, even after "thanks", defaults to investigation.
  const refersBack =
    /\b(?:that|this|it|those|above|previous|your answer|your conclusion|your recommendation)\b/.test(
      rest,
    );
  const explain =
    /\b(?:why|how|explain|expand|summari[sz]e|rephrase|simplify|clarify|elaborate|example|break down|mean|simpler|details?|plain english|shorter)\b/.test(
      rest,
    );
  if (
    evidence &&
    explain &&
    !/\b(?:also|and (?:what|how|why)|else|other|new|next)\b/.test(rest)
  ) {
    const known = new Set(
      (evidence.brief + " " + (evidence.disagreements ?? ""))
        .toLowerCase()
        .match(/[\p{L}\d_]{4,}/gu),
    );
    const overlap = (rest.match(/[\p{L}\d_]{4,}/gu) ?? []).some((w) =>
      known.has(w),
    );
    if (
      refersBack ||
      overlap ||
      /^(?:why|how so|please elaborate|give me an example|more detail)[\s?.!]*$/.test(
        rest,
      )
    )
      return "followup";
  }
  return "plan";
}

// IDs are scoped to this Sol packet. A path mentioned only in a worker's
// free-text finding is never promoted to a checked evidence reference.
const refID = (i, j) => "R" + (i + 1) + "." + (j + 1);
export function indexReports(reports, tree) {
  return reports.map(({ question, uid, report }, i) => ({
    question,
    uid,
    finding: report.finding,
    evidence: report.citations.map((path, j) => {
      const [name, line] = path.split(":");
      const code = tree.files[name]?.split("\n")[Number(line) - 1];
      assert(typeof code === "string");
      return { id: refID(i, j), path, code: code.slice(0, 640) };
    }),
  }));
}
export function checkBrief(reports, { brief, citations, disagreements }) {
  assert(
    [brief, disagreements].every(
      (x) =>
        typeof x === "string" &&
        x.trim() &&
        x.length <= 6000 &&
        !/\.[\w]+:\d+/.test(x),
    ),
  );
  assert(Array.isArray(citations) && citations.length <= 24);
  const refs = new Map();
  reports.forEach(({ report }, i) => {
    const ids = report.citations.map((path, j) => {
      const id = refID(i, j);
      refs.set(id, path);
      return id;
    });
    assert(ids.some((id) => citations.includes(id)));
  });
  assert(citations.every((id) => refs.has(id)));
  return {
    brief,
    citations: [...new Set(citations.map((id) => refs.get(id)))],
    disagreements,
  };
}

export function approval(root, state, directory, workspace) {
  const project = basename(directory);
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(project) ||
    join(root, project) !== directory
  )
    return;
  const file = join(state, "access", project + ".json");
  if (!existsSync(file)) return;
  assert(realpathSync.native(file) === file);
  const data = JSON.parse(readFileSync(file, "utf8"));
  const git = join(directory, ".git");
  assert(
    realpathSync.native(directory) === directory &&
      realpathSync.native(git) === git,
  );
  const stat = statSync(git, { bigint: true });
  assert(
    stat.isDirectory() &&
      data.identity === stat.dev + ":" + stat.ino &&
      data.workspace === workspace &&
      data.project === project &&
      /^[a-f0-9-]{36}$/.test(data.enrollment),
    "Stale enrollment",
  );
  return data.enrollment;
}
export function workspacePlugin(config, fixture) {
  const { root, state, workspace, secret } = config;
  return {
    id: "workspace.native",
    async setup(ctx) {
      const directory = ctx.location.directory;
      const audit = (row) =>
        appendFileSync(
          join(state, "audit"),
          JSON.stringify({ at: Date.now(), ...row }) + "\n",
          { mode: 0o600 },
        );
      const key = (id) => {
        assert(/^ses_[a-zA-Z0-9]+$/.test(id));
        return join(state, id + ".json");
      };
      const sign = (payload) =>
        createHmac("sha256", secret).update(payload).digest("hex");
      const current = () =>
        config.version
          ? approval(root, state, directory, workspace)
          : undefined;
      const enrollment = current();
      const development = !!enrollment;
      const host = {
        development,
        enrollment,
        async build(tree) {
          assert(this.development);
          const { buildTree } = await import("../managed/dist/buildTree.js");
          return buildTree(directory, tree);
        },
        async keep(tree, accepted, authorize) {
          assert(this.development);
          const { keepLocal } = await import("../managed/dist/buildTree.js");
          const branch = "candidate-" + accepted.digest.slice(0, 12);
          return {
            branch,
            commit: keepLocal(
              directory,
              tree,
              accepted.edits,
              branch,
              accepted.digest,
              authorize,
            ),
          };
        },
        workspace,
        intent: (text, evidence) =>
          intent(text, evidence, development || fixture?.development === true),
        indexReports,
        checkBrief,
        open: (id, text = "") => {
          assert(current() === enrollment);
          let branch;
          if (development && id) {
            if (existsSync(key(id))) {
              const { payload, signature } = JSON.parse(
                readFileSync(key(id), "utf8"),
              );
              assert(sign(payload) === signature);
              const previous = JSON.parse(payload);
              if (
                previous.directory === directory &&
                previous.enrollment === enrollment
              )
                branch = previous.branch;
            }
            const start =
              /^start from (candidate-[a-z0-9-]{1,60}|HEAD)[:,. ]+(.+)$/i.exec(
                text,
              );
            if (start)
              branch = start[1].toUpperCase() === "HEAD" ? undefined : start[1];
          }
          return snapshot(
            root,
            directory,
            development ? "develop" : "investigate",
            branch,
          );
        },
        head: (tree) => {
          assert(current() === enrollment);
          return head(directory, tree?.branch);
        },
        digest,
        load(id, tree) {
          if (!existsSync(key(id))) return;
          const { payload, signature } = JSON.parse(
            readFileSync(key(id), "utf8"),
          );
          assert(sign(payload) === signature);
          const record = JSON.parse(payload);
          if (
            record.id === id &&
            record.enrollment === enrollment &&
            record.branch === tree.branch &&
            record.directory === directory &&
            record.revision === tree.revision &&
            record.base === digest(tree)
          )
            return record;
        },
        save(id, tree, record) {
          const payload = JSON.stringify({
            id,
            enrollment,
            branch: tree.branch,
            directory,
            revision: tree.revision,
            base: digest(tree),
            ...record,
          });
          const tmp = key(id) + "." + randomUUID();
          writeFileSync(
            tmp,
            JSON.stringify({ payload, signature: sign(payload) }),
            { mode: 0o600, flag: "wx" },
          );
          renameSync(tmp, key(id));
        },
      };
      await investigationPlugin(
        { directory, secret, audit, host },
        fixture,
      ).setup(ctx);
      audit({ action: "ready", directory, version: config.version });
    },
  };
}
