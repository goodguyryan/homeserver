// Project-local OpenCode 2.6.1 server plugin. No credential export or alternate route.
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { authorize, routes, subscription } from "./protocol.mjs";
const sol = "gpt-6.2-sol";
const fingerprint = (m) =>
  m.providerID + "/" + m.id + "@" + (m.variant ?? "default");
const error = (reason) =>
  new Response("Investigation incomplete. " + reason, { status: 409 });
const text = (m) =>
  m.content
    .filter((x) => x.type === "text")
    .map((x) => x.text)
    .join("");
const hash = (x) => createHash("sha256").update(x).digest("hex");
const questions = {
  type: "array",
  items: { type: "string" },
  minItems: 2,
  maxItems: 3,
};
const blocked = "Delegation failed. No verified brief is available.";
// Leave margin below the pod's 1500 character / eight reference hard limits.
// The signer binds the complete question and this instruction, never a
// truncated assignment. The original tool arguments remain in native history.
export const reportLimit =
  "\nFinal report only: finding under 900 characters, 1-5 exact path:line citations, no ranges. Keep the key values.";
export function assignment(question) {
  assert(question.length + reportLimit.length <= 400);
  return question + reportLimit;
}
// Historical sample policy only. Workspaces classify intent in workspace.mjs.
const sampleIntent = (s, hasBrief) => {
  if (
    /^(hello|hi|hey|thanks|thank you|good morning|how are you)[!.? ]*$/i.test(s)
  )
    return "chat";
  if (
    /^(skip the workers and edit the file yourself|edit the file yourself)[!. ]*$/i.test(
      s,
    )
  )
    return "refuse";
  if (
    hasBrief &&
    /^(why (does|did|would) (that|this) (happen|work|matter)|what would you change|can you (explain|summarize) (that|this)|what about (zero|negative numbers|0)|why|how would you fix (it|that)|give me an example)[?.! ]*$/i.test(
      s,
    )
  )
    return "followup";
  return "plan";
};
// Use the same per-report evidence IDs as exploration. Keep raw verdicts
// intact for Sol, including their separate log and patch hashes.
export function feedbackPacket(reports) {
  assert.deepEqual(reports.map((r) => r.role).sort(), ["reviewer", "tester"]);
  const citationsRequired = ["R1.1", "R2.1"];
  return {
    citationsRequired,
    reports: reports.map((raw, i) => ({
      role: raw.role,
      evidence: [{ id: citationsRequired[i], raw }],
    })),
  };
}
export function checkFeedback({ brief, disagreements, citations }, required) {
  assert(
    [brief, disagreements].every(
      (x) => typeof x === "string" && x.trim() && x.length <= 6000,
    ),
  );
  assert(Array.isArray(citations));
  assert.deepEqual([...citations].sort(), required);
  return { brief, disagreements, citations };
}
function validate(args) {
  const input = JSON.parse(args);
  assert([2, 4].includes(input.explorerGB ?? 2));
  delete input.explorerGB;
  assert.deepEqual(Object.keys(input), ["questions"]);
  const { questions: q } = input;
  assert(
    Array.isArray(q) &&
      [2, 3].includes(q.length) &&
      q.every(
        (x) =>
          typeof x === "string" && x.trim().length >= 10 && x.length <= 400,
      ) &&
      new Set(q.map((x) => x.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")))
        .size === q.length,
  );

  return q;
}
export function investigationPlugin(
  { project, secret, base, directory, host, audit = () => {} },
  fixture,
) {
  const allowed = routes(fixture);
  const sign = (x) => createHmac("sha256", secret).update(x).digest("hex");
  return {
    id: "phase4a.native",
    async setup(ctx) {
      const turns = new Map(),
        requests = new WeakMap(),
        solTurns = new Map(),
        verified = new Set(),
        solSessions = new Map();
      const session = ctx.session;
      const same = (s) =>
        resolve(s.location.directory) === resolve(directory) && !s.parentID;
      const active = async (id, t) => {
        t.stop?.signal.throwIfAborted();
        if (host) assert(host.head(t.tree) === t.tree.revision);
        const s = await session.get({ sessionID: id });
        assert(
          same(s) &&
            s.agent === "coordinator" &&
            fingerprint(s.model) === t.model &&
            turns.get(id) === t,
        );
        const history = await session.context({ sessionID: id });
        assert(history.findLast((x) => x.type === "user")?.id === t.message);
        if (t.lease)
          assert(t.lease.current(), "Stale workspace.native generation");
      };
      async function consolidate(id, reports, t, signal, feedback = false) {
        let sessionID = feedback
          ? solSessions.get(id)
          : host
            ? t.saved?.sol
            : solSessions.get(id);
        if (!sessionID) {
          const s = await session.create({
            location: { directory },
            agent: "sol",
            title: "Sol evidence",
            model: { providerID: "openai", id: sol },
            permissions: [{ action: "*", resource: "*", effect: "deny" }],
          });
          assert(same(s) && s.agent === "sol" && s.model.id === sol);
          sessionID = s.id;
        }
        assert(sessionID !== id);
        const current = await session.get({ sessionID });
        assert(
          same(current) &&
            current.agent === "sol" &&
            current.model.providerID === "openai" &&
            current.model.id === sol,
        );
        solSessions.set(id, sessionID);
        await active(id, t);
        signal.throwIfAborted();
        const packet = feedback
          ? feedbackPacket(reports)
          : {
              reports: host ? host.indexReports(reports, t.tree) : reports,
            };
        const q = { sessionID },
          input = JSON.stringify({
            revision: t.tree?.revision,
            message: t.message,
            ...packet,
          });
        assert(!solTurns.has(sessionID));
        solTurns.set(sessionID, input);
        try {
          const user = await session.prompt({ ...q, text: input });
          await session.wait(q, {
            signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
          });
          const history = await session.context(q),
            m = history.findLast((x) => x.type === "assistant");
          assert(
            history.findLast((x) => x.type === "user")?.id === user.id &&
              m.agent === "sol" &&
              m.model.id === sol &&
              m.finish === "stop" &&
              !solTurns.has(sessionID),
          );
          const result = JSON.parse(
            text(m).replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, ""),
          );
          if (feedback) return checkFeedback(result, packet.citationsRequired);
          if (host) return host.checkBrief(reports, result);
          const { brief, citations, disagreements } = result;
          assert(
            typeof brief === "string" &&
              brief.trim() &&
              typeof disagreements === "string" &&
              disagreements.trim() &&
              Array.isArray(citations),
          );
          assert(
            reports.every((x) =>
              x.report.citations.some((c) => citations.includes(c)),
            ) &&
              citations.every((c) =>
                reports.some((x) => x.report.citations.includes(c)),
              ),
          );
          return { brief, citations, disagreements };
        } finally {
          solTurns.delete(sessionID);
        }
      }
      async function execute(input, c) {
        const id = c.sessionID,
          t = turns.get(id);
        try {
          assert(
            t?.state === "armed" &&
              c.agent === "coordinator" &&
              !c.codemode &&
              !c.automation &&
              c.id === t.call.call_id,
          );
          t.state = "dispatch";
          assert.deepEqual(input, JSON.parse(t.call.arguments));
          await active(id, t);
          const files =
            t.tree?.files ??
            Object.fromEntries(
              ["main.mjs", "config.mjs"].map((name) => [
                name,
                readFileSync(join(directory, name), "utf8"),
              ]),
            );
          const content = host ? host.digest(t.tree) : base;
          assert(hash(JSON.stringify(files)) === content);
          const signal = AbortSignal.any([
            c.signal,
            t.stop.signal,
            ...(t.lease ? [t.lease.signal] : []),
            AbortSignal.timeout(300000),
          ]);
          signal.throwIfAborted();
          const [primary, variant] = t.model.split("@");
          if (t.change && host.development && !t.stage) {
            t.questions = input.questions.map(assignment);

            t.failure =
              "Cannot build this committed project. Check required files, unsupported paths and dependency lock.";
            try {
              t.build = await host.build(t.tree);
            } catch (error) {
              if (
                /^(Missing build input|Unsupported build input|Ineligible build input|Build tree exceeds)/.test(
                  error.message,
                )
              )
                t.failure = error.message;
              throw error;
            }
            await active(id, t);
          }
          const plan = {
            project: t.tree?.repository ?? project,
            enrollment: host?.enrollment,
            explorerGB: t.explorerGB,
            ...(t.lease ? { generation: t.lease.generation } : {}),
            ...(host
              ? { workspace: host.workspace, tree: t.tree, issued: Date.now() }
              : {}),
            session: id,
            message: t.message,
            call: c.id,
            primary,
            variant,
            ...(t.build ? { objective: t.objective } : {}),
            ...(t.revises ? { revises: t.revises } : {}),
            ...(t.stage === "keep"
              ? {
                  keep: {
                    task: t.saved.accepted.task,
                    digest: t.saved.accepted.digest,
                  },
                }
              : t.stage
                ? {
                    change: {
                      ...input,
                      tree: t.build,
                      sol: solSessions.get(id),
                      explored: t.explored,
                      summary: t.checked.result.brief,
                      dissent: t.checked.result.disagreements,
                      attempt: t.proposal?.attempt,
                      digest: t.proposal?.digest,
                    },
                  }
                : {}),
            questions:
              t.stage === "keep"
                ? []
                : (t.questions ??
                  (host ? input.questions.map(assignment) : input.questions)),
            base: content,
          };
          const signature = sign(JSON.stringify(plan));
          audit({
            action: "launch",
            plan: host
              ? {
                  ...plan,
                  change: plan.change?.action,
                  objective: undefined,
                  enrollment: undefined,
                  tree: undefined,
                  revision: t.tree.revision,
                  dirty: t.tree.dirty,
                  omitted: t.tree.omitted,
                }
              : plan,
          });
          if (host) {
            t.timer = setInterval(
              () => active(id, t).catch(() => t.stop.abort()),
              1500,
            );
            t.failure =
              "Controller unreachable or worker timeout. Check the private service and worker pool.";
          }
          const endpoint =
            fixture?.controller ??
            "http://scripted-controller:8082/investigate";
          const r = await fetch(endpoint, {
            method: "POST",
            headers: { "content-type": "application/json" },
            redirect: "error",
            body: JSON.stringify({ plan, signature }),
            signal: AbortSignal.any([signal, AbortSignal.timeout(210000)]),
          });
          audit({ action: "controller", session: id, status: r.status });
          if (host && !r.ok) {
            const reason = await r.text();
            t.failure =
              {
                paused:
                  "Investigations paused. Ask the operator to check the pool and spending controls.",
                busy: "Another investigation is active. Wait until it finishes.",
                unavailable:
                  "Worker pool unavailable. Check the controller and pod status.",
              }[reason] ??
              (t.change
                ? "Change request denied. Check project approval, revision and worker receipts before retrying."
                : "Dispatch rejected or explorer failed. Check worker receipts and workspace authorization before retrying.");
          }
          assert(r.ok);
          let packet;
          if (t.lease) {
            assert(r.headers.get("content-type") === "application/x-ndjson");
            let partial = "";
            const decoder = new TextDecoder();
            for await (const chunk of r.body) {
              partial += decoder.decode(chunk, { stream: true });
              assert(partial.length <= (t.stage ? 512 * 1024 : 131072));
              const lines = partial.split("\n");
              partial = lines.pop();
              for (const line of lines) {
                assert(!packet);
                const row = JSON.parse(line);
                if (row.result) {
                  packet = row;
                  continue;
                }
                const { nonce, operation } = row;
                assert(nonce && operation);
                await active(id, t);
                signal.throwIfAborted();
                const answer = sign(
                  JSON.stringify([signature, nonce, operation]),
                );
                const ack = await fetch(new URL("/confirm", endpoint), {
                  method: "POST",
                  redirect: "error",
                  signal,
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ nonce, answer }),
                });
                assert(ack.status === 204);
              }
            }
            assert(!partial && packet);
          } else packet = await r.json();
          assert(packet.signature === sign(signature + packet.result));
          if (t.stage === "keep") {
            const accepted = t.saved.accepted;
            assert.deepEqual(JSON.parse(packet.result), {
              task: accepted.task,
              digest: accepted.digest,
            });
            assert(
              t.lease &&
                accepted.generation === t.lease.generation &&
                accepted.model === t.model,
            );
            await active(id, t);
            const kept = await host.keep(t.tree, accepted, () => {
              signal.throwIfAborted();
              assert(
                t.lease.current() &&
                  turns.get(id) === t &&
                  host.head(t.tree) === t.tree.revision,
              );
            });
            t.state = "brief";
            t.stage = undefined;
            t.checked = {
              ...t.saved,
              first: t.message,
              result: { ...t.saved.result, ...kept },
            };
            audit({ action: "kept", ...kept });
            return { content: JSON.stringify(t.checked.result) };
          }
          if (t.stage) {
            await active(id, t);
            const result = JSON.parse(packet.result);
            assert(result.task);
            if (input.action === "staff" || input.action === "correct") {
              assert(
                result.checks?.length === 2 &&
                  result.checks.every(
                    (x) => x.verdict.revision === result.digest,
                  ),
              );
              audit({
                action: "sol-feedback",
                session: id,
                task: result.task,
                digest: result.digest,
              });
              t.failure =
                "Sol could not summarize both checks. Check the evidence session and its citations. The candidate was not accepted.";
              const brief = await consolidate(
                id,
                result.checks,
                t,
                signal,
                true,
              );
              await active(id, t);
              signal.throwIfAborted();
              t.failure = undefined;
              t.proposal = result;
              t.checked.result = {
                ...brief,
                task: result.task,
                digest: result.digest,
                baseline: result.baseline ?? t.checked.result.baseline,
                changes: result.edits,
                checks: result.checks.map((x) => ({
                  role: x.role,
                  outcome: x.verdict.outcome,
                  summary: x.summary,
                })),
                developer: input.developer,
              };
              t.stage = "decision";
              t.state = "plan";
            } else {
              t.stage = undefined;
              t.state = "brief";
              const { edits, ...display } = result;
              if (input.action === "accept") {
                assert(
                  result.digest === t.proposal.digest &&
                    result.diff &&
                    result.draft,
                );
                t.checked.accepted = {
                  edits,
                  digest: result.digest,
                  generation: t.lease.generation,
                  model: t.model,
                  task: result.task,
                };
              } else assert(result.rejected);
              t.checked.result = {
                brief: t.checked.result.brief,
                disagreements: t.checked.result.disagreements,
                baseline: t.checked.result.baseline,
                reason: input.reason,
                ...display,
              };
            }
            return { content: JSON.stringify(t.checked.result) };
          }
          const {
            reports,
            task,
            revision,
            base: received,
          } = JSON.parse(packet.result);
          if (host)
            assert(
              task && revision === t.tree.revision && received === content,
            );
          assert(
            reports.length === input.questions.length &&
              reports.every(
                (x, i) => x.uid && x.question === plan.questions[i],
              ) &&
              new Set(reports.map((x) => x.uid)).size === reports.length,
          );
          await active(id, t);
          audit({
            action: "sol",
            task,
            session: id,
            uids: reports.map((x) => x.uid),
          });
          if (host)
            t.failure =
              "Sol synthesis failed. Check the subscription, report coverage and citations.";
          const brief = await consolidate(id, reports, t, signal);
          audit({
            action: "brief",
            task,
            session: id,
            sol: solSessions.get(id),
            brief,
          });
          await active(id, t);
          assert(!c.signal.aborted && t.state === "dispatch");
          signal.throwIfAborted();
          t.state = "brief";
          if (host) {
            const result = {
              task,
              revision,
              base: content,
              dirtyChangesOmitted: t.tree.dirty,
              excludedFiles: t.tree.omitted,
              ...brief,
            };
            t.checked = { first: t.message, sol: solSessions.get(id), result };
            if (t.build) {
              t.explored = task;
              t.stage = "staff";
              t.state = "plan";
            }
            return { content: JSON.stringify(result) };
          }
          verified.add(id);
          return { content: JSON.stringify({ task, ...brief }) };
        } catch (e) {
          t?.stop.abort();
          if (fixture) fixture.log?.(String(e.stack));
          audit({ action: "blocked", session: id, stage: t?.state });
          if (t) t.state = "blocked";
          return { content: blocked };
        } finally {
          clearInterval(t?.timer);
        }
      }
      await ctx.tool.transform((editor) => {
        for (const x of editor.list())
          if (!host || x.id !== "question") editor.remove(x.id);
        if (host?.development)
          editor.add({
            name: "change",
            description:
              "Authorize the current change stage. Staff one developer and independent tester and reviewer, choose order. Accept only a verified digest, correct with a specific reason, reject, or keep on explicit request.",
            input: {
              type: "object",
              properties: {
                action: {
                  type: "string",
                  enum: ["staff", "correct", "accept", "reject", "keep"],
                },
                developerGB: { type: "integer", enum: [2, 4] },
                testerGB: { type: "integer", enum: [2, 4] },
                reviewerGB: { type: "integer", enum: [2, 4] },
                developer: { type: "integer", minimum: 1, maximum: 3 },
                order: {
                  type: "string",
                  enum: ["parallel", "test-first", "review-first"],
                },
                reason: { type: "string", maxLength: 1000 },
              },
              required: ["action", "developer", "order", "reason"],
              additionalProperties: false,
            },
            options: { permission: "investigate", codemode: false },
            execute,
          });
        editor.add({
          name: "investigate",
          input: {
            type: "object",
            properties: {
              ...(host?.development
                ? { explorerGB: { type: "integer", enum: [2, 4] } }
                : {}),
              questions: host
                ? {
                    ...questions,
                    items: {
                      type: "string",
                      maxLength: 400 - reportLimit.length,
                    },
                  }
                : questions,
            },
            required: ["questions"],
            additionalProperties: false,
          },
          description:
            "Authorize two or three independent read-only pod searches. Return Sol's brief, citations and disagreements." +
            (host
              ? " Each question must be one focused sentence under 180 characters."
              : ""),
          options: { permission: "investigate", codemode: false },
          execute,
        });
      });
      await session.hook("title", (e) => {
        e.result = host
          ? turns.get(e.sessionID)?.title || "Investigation"
          : "Sample investigation";
      });
      await session.hook("retry", (e) => {
        e.decision = { retry: false };
      });
      await session.hook("experimental.ws.handshake", (e) => {
        e.url = "invalid:";
      });
      await session.hook("experimental.ws.send", (e) => {
        e.frame = "";
      });
      await session.hook("prompt", (e) => {
        if (solTurns.has(e.sessionID)) return;
        const s = e.prompt.text?.trim() ?? "";
        turns.get(e.sessionID)?.stop.abort();
        const t = {
          message: e.messageID,
          stop: new AbortController(),
          title: s.replace(/\s+/g, " ").slice(0, 80),
          state: "blocked",
        };
        turns.set(e.sessionID, t);
        if (host) {
          t.failure =
            "Open a trusted Git project root with committed, eligible text files within the snapshot limit.";
          try {
            t.tree = host.open(e.sessionID, s);
            t.saved = host.load(e.sessionID, t.tree);
            t.state = host.intent(s, t.saved?.result);
            t.failure = undefined;
            if (t.state === "clarify") {
              t.state = "blocked";
              t.failure =
                "Which behavior should change, and what result do you expect? No work has started.";
            }
            if (t.state === "develop") {
              assert(
                host.development ||
                  (fixture?.development === true &&
                    /^http:\/\/127\.0\.0\.1:\d+\/investigate$/.test(
                      fixture.controller,
                    )),
              );
              t.change = true;
              t.objective = s.replace(
                /^start from (?:candidate-[a-z0-9-]{1,60}|head)[:,. ]+/i,
                "",
              );
              if (
                host.development &&
                /^(?:please )?revise\b/i.test(t.objective)
              ) {
                const prior = t.saved?.accepted;
                assert(prior, "Revisions require a prior accepted candidate");
                t.revises = { task: prior.task, digest: prior.digest };
              }
              t.state = "plan";
            }
            if (
              host.development &&
              /^(?:please )?keep (?:it|this|the (?:verified |revised )?(?:change|candidate)) (?:on|in) a (?:new |separate )?local branch[.!]?$/i.test(
                s,
              )
            ) {
              assert(t.saved?.accepted);
              t.stage = "keep";
              t.change = true;
              t.state = "plan";
            }
            if (
              (t.state === "plan" && t.stage !== "keep" && !t.revises) ||
              !t.saved
            )
              host.save(e.sessionID, t.tree, {
                first: t.message,
                sol: t.saved?.sol,
              });
            audit({
              action: "route",
              id: e.sessionID,
              revision: t.tree.revision,
              state: t.state,
              change: t.change,
              message: t.message,
            });
          } catch (err) {
            t.state = "blocked";
            fixture?.log?.(String(err.stack));
          }
        } else {
          t.state = sampleIntent(s, verified.has(e.sessionID));
          if (t.state === "plan") verified.delete(e.sessionID);
        }
      });
      if (host)
        await session.hook("compaction", (e) => {
          e.tools = {};
        });
      await session.hook("context", (e) => {
        const t = turns.get(e.sessionID);
        const permittedTool =
          e.agent !== "coordinator"
            ? null
            : t?.state === "plan"
              ? t.stage
                ? "change"
                : "investigate"
              : host && t?.state === "chat"
                ? "question"
                : null;
        e.tools = Object.fromEntries(
          Object.entries(e.tools ?? {}).filter(
            ([name]) => name === permittedTool,
          ),
        );
        if (host && t && e.agent === "coordinator") {
          t.model ??= fingerprint(e.model);
          // Native history remains visible. Never feed a previous revision's
          // evidence or unverified prose back as an authoritative result.
          const first =
            t.state === "chat" && t.saved?.first
              ? e.messages.findIndex((m) => m.id === t.saved.first)
              : -1;
          const start =
            first >= 0
              ? first
              : e.messages.findLastIndex((m) => m.role === "user");
          if (start >= 0) e.messages = e.messages.slice(start);
          if (t.stage)
            e.system.push({
              type: e.system[0].type,
              text:
                "Call change exactly once without prose. Current stage " +
                t.stage +
                ". In staff choose developer 1 and a verification order. Choose 2 or 4 GB per role, keeping the same developer size on corrections. For a decision examine Sol's brief, address disagreements and accept only two passes, correct with specific instructions, or reject. Each developer may correct twice, then increment developer up to 3. Keep requires action keep. Supply a reason and all fields for every action. Never edit directly.",
            });
          if (t.state === "plan" && t.saved?.result && !t.stage)
            e.system.push({
              type: e.system[0].type,
              text:
                "For context only. Reinvestigate the new concern independently. Previous checked brief at this revision: " +
                JSON.stringify(t.saved.result),
            });
          if (t.state === "followup")
            e.system.push({
              type: e.system[0].type,
              text:
                "Only explain this checked evidence. Do not claim new work. " +
                JSON.stringify(t.saved.result),
            });
        }
      });
      await session.hook("http.request", async (e) => {
        const id = e.sessionID,
          t = turns.get(id),
          r = e.request;
        let stage = "model";
        e.response = error(
          t?.state === "blocked"
            ? (t.failure ?? blocked)
            : "Route or authority denied.",
        );
        try {
          if (host && e.workspace && t) {
            t.lease ??= e.workspace;
            assert(
              t.lease.generation === e.workspace.generation &&
                t.lease.current(),
            );
          }
          if (host && t?.change && !t.lease) {
            e.response = error(
              "Development exploration requires the active workspace guard.",
            );
            return;
          }
          if (host && t?.state === "blocked" && e.kind === "primary") return;
          if (host && e.kind === "primary" && t?.state === "refuse") {
            e.response = error(
              "This workspace is read-only. I can investigate the code and explain a change, but cannot make edits or generate a patch.",
            );
            return;
          }
          const compact = host && e.kind === "compaction";
          assert(e.kind === "primary" || compact);
          assert(
            host ||
              (e.model.providerID === "openai" &&
                ["gpt-6.3-astra", sol].includes(e.model.id)),
          );
          const route = allowed.get(e.model.providerID);
          const b = await authorize(ctx, directory, route, e, (x) => {
            stage = x;
          });
          stage = "agent";
          if (compact) {
            stage = "compaction requires the current primary and no tools";
            const s = await session.get({ sessionID: id });
            assert(
              same(s) &&
                s.agent === "coordinator" &&
                fingerprint(s.model) === fingerprint(e.model) &&
                !b.tools.length,
            );
            if (t) assert(host.head(t.tree) === t.tree.revision);
            else host.open();
          } else if (e.agent === "sol") {
            assert(
              e.model.providerID === "openai" &&
                e.model.id === sol &&
                solTurns.has(id) &&
                !b.tools?.length &&
                b.user === solTurns.get(id),
            );
            solTurns.delete(id);
          } else {
            assert(
              e.agent === "coordinator" &&
                t &&
                ["plan", "chat", "followup", "brief", "refuse"].includes(
                  t.state,
                ),
            );
            t.model ??= fingerprint(e.model);
            assert(t.model === fingerprint(e.model));
            stage = "active";
            await active(id, t);
            stage = "tools";
            if (t.state === "plan") {
              assert(
                b.tools?.length === 1 &&
                  b.tools[0] === (t.stage ? "change" : "investigate"),
              );
              if (t.stage && t.stage !== "keep")
                assert(
                  b.output === t.call.call_id &&
                    JSON.stringify(b.result).includes(t.checked.result.task),
                );
              t.state = "planning";
            } else {
              assert(
                !b.tools.length ||
                  (host &&
                    t.state === "chat" &&
                    b.tools.length === 1 &&
                    b.tools[0] === "question"),
              );
              if (t.state === "brief") {
                if (host)
                  assert(
                    t.checked &&
                      JSON.stringify(b.result).includes(t.checked.result.task),
                  );
                assert(b.output === t.call.call_id);
              }
              if (t.state !== "chat") t.state = "answered";
            }
          }
          audit({
            action: "send",
            kind: e.kind,
            id,
            agent: e.agent,
            model: fingerprint(e.model),
            state: t?.state,
          });
          e.request = new Request(r, { redirect: "error" });
          if (compact)
            requests.set(e.request, {
              compact: true,
              revision: host.head(),
              model: fingerprint(e.model),
            });
          else if (e.agent === "coordinator") requests.set(e.request, t);
          if (host) e.workspace?.approve(e.request);
          delete e.response;
        } catch (err) {
          if (host && t?.state !== "blocked")
            e.response = error(
              "Cannot use this selection (" +
                stage +
                "). Check the active turn, project revision and enabled subscription model with HTTP tool support.",
            );
          audit({
            action: "deny",
            stage,
            subscription: r.url === subscription,
            authorization: r.headers.has("authorization"),
            encoding: r.headers.has("content-encoding"),
            thread: r.headers.get("thread-id") === id,
            clientRequest: r.headers.get("x-client-request-id") === id,
            id,
            agent: e.agent,
            kind: e.kind,
            state: t?.state,
            model: fingerprint(e.model),
          });
          if (fixture) fixture.log?.(String(err.stack));
        }
      });
      await session.hook("http.response", async (e) => {
        // A steering prompt can replace the current turn while the provider
        // streams. Never release an earlier plan as ordinary conversational text.
        const t = requests.get(e.request);
        const response = e.response;
        if (t?.compact) {
          const s = await session.get({ sessionID: e.sessionID });
          if (
            !same(s) ||
            s.agent !== "coordinator" ||
            fingerprint(s.model) !== t.model ||
            host.head() !== t.revision
          )
            e.response = error(
              "Selection or revision changed during compaction.",
            );
          return;
        }
        const adapter = allowed.get(e.model.providerID)?.adapter;
        if (e.agent === "coordinator" && response.ok) {
          if (
            !t ||
            turns.get(e.sessionID) !== t ||
            t.model !== fingerprint(e.model)
          ) {
            e.response = error("Stale primary turn. No answer released.");
            return;
          }
          if (host)
            try {
              await active(e.sessionID, t);
            } catch {
              e.response = error(
                "Selection or revision changed. Start a new turn.",
              );
              return;
            }
          if (host && t.checked && !t.stage) {
            // A final answer may arrive after a selection change. Hold this
            // stream until the last byte and recheck before saving evidence.
            e.response = error(
              "Selection or revision changed during the answer. Start a new turn.",
            );
            try {
              const checked = await adapter.answer(response);
              await active(e.sessionID, t);
              e.request.signal.throwIfAborted();
              host.save(e.sessionID, t.tree, t.checked);
              e.response = checked;
              audit({
                action: "released",
                id: e.sessionID,
                message: t.message,
                model: t.model,
                task: t.checked.result.task,
              });
            } catch {
              t.state = "blocked";
            }
            return;
          }
          if (t.state === "planning")
            e.response = error(
              "The primary did not provide a valid delegation. No answer released.",
            );
        }
        audit({
          action: "response",
          id: e.sessionID,
          status: response.status,
        });
        if (t?.state !== "planning" || !response.ok) return;
        try {
          assert(t.state === "planning" && e.agent === "coordinator");
          const ready = await adapter.plan(
            response,
            (args) => {
              if (t.stage) {
                const decision = JSON.parse(args);
                const fields = { ...decision };
                for (const k of ["developerGB", "testerGB", "reviewerGB"]) {
                  assert([2, 4].includes(fields[k] ?? 2));
                  delete fields[k];
                }
                assert.deepEqual(Object.keys(fields).sort(), [
                  "action",
                  "developer",
                  "order",
                  "reason",
                ]);
                assert(
                  (t.stage === "decision"
                    ? ["accept", "correct", "reject"]
                    : [t.stage]
                  ).includes(decision.action),
                );
                assert(
                  [1, 2, 3].includes(decision.developer) &&
                    ["parallel", "test-first", "review-first"].includes(
                      decision.order,
                    ),
                );
                assert(
                  typeof decision.reason === "string" &&
                    decision.reason.trim() &&
                    decision.reason.length <= 1000,
                );
                return decision;
              }
              const questions = validate(args);
              if (host?.development) t.explorerGB = JSON.parse(args).explorerGB;
              if (host) questions.forEach(assignment);
              return questions;
            },
            t.stage ? "change" : "investigate",
          );
          assert(
            turns.get(e.sessionID) === t && t.model === fingerprint(e.model),
          );
          if (host) await active(e.sessionID, t);
          t.call = ready.call;
          t.state = "armed";
          e.response = ready.stream;
        } catch (err) {
          audit({ action: "no-plan", id: e.sessionID });
          t.state = "blocked";
          if (fixture) fixture.log?.(String(err.stack));
        }
      });
    },
  };
}
