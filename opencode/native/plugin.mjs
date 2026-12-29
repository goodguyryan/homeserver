// Project-local OpenCode 2.6.1 server plugin. No credential export or alternate route.
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

// OpenCode's ChatGPT token-sharing integration uses the Responses URL.
// A matching URL alone cannot distinguish subscription and API-key traffic.
const subscription = "https://api.openai.com/v1/responses";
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
const permitted = (s, hasBrief) => {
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
// Preflight the entire planning response before the app can display any text.
// Only replay the one authorized call, dropping preambles and reasoning.
export async function planning(response) {
  const stream = await response.text();
  assert(stream.length < 1048576);
  const events = stream
    .split(/\r?\n/)
    .filter((l) => l.startsWith("data:") && !l.includes("[DONE]"))
    .map((l) => JSON.parse(l.slice(5)));
  const completed = events.find(
    (e) => e.type === "response.completed",
  )?.response;
  const calls = events.filter(
    (e) =>
      e.type === "response.output_item.done" && e.item.type === "function_call",
  );
  assert(completed?.status === "completed" && calls.length === 1);
  const item = calls[0].item;
  assert(item.name === "investigate" && item.call_id && item.id);
  const { questions: q } = JSON.parse(item.arguments);
  assert(
    Array.isArray(q) &&
      [2, 3].includes(q.length) &&
      q.every(
        (x) =>
          typeof x === "string" && x.trim().length >= 10 && x.length <= 400,
      ) &&
      new Set(q.map((x) => x.toLowerCase().replace(/[^a-z0-9]/g, ""))).size ===
        q.length,
  );
  const event = (type, data) =>
    "event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n";
  const base = {
    id: completed.id,
    model: completed.model,
    created_at: completed.created_at,
    object: "response",
  };
  const call = {
    type: "function_call",
    name: "investigate",
    id: item.id,
    call_id: item.call_id,
    arguments: JSON.stringify({ questions: q }),
    status: "completed",
  };
  const body =
    event("response.created", {
      response: { ...base, status: "in_progress", output: [] },
    }) +
    event("response.output_item.added", {
      output_index: 0,
      item: { ...call, arguments: "", status: "in_progress" },
    }) +
    event("response.function_call_arguments.delta", {
      output_index: 0,
      item_id: call.id,
      delta: call.arguments,
    }) +
    event("response.output_item.done", { output_index: 0, item: call }) +
    event("response.completed", {
      response: {
        ...base,
        status: "completed",
        usage: completed.usage,
        output: [call],
      },
    });
  return {
    stream: new Response(body, {
      headers: { "content-type": "text/event-stream" },
    }),
    call,
  };
}

export function investigationPlugin(
  { project, secret, base, directory, audit = () => {} },
  fixture,
) {
  if (fixture)
    assert(
      /^http:\/\/127\.0\.0\.1:\d+\/subscription\/v1\/responses$/.test(
        fixture.url,
      ),
    );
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
        const s = await session.get({ sessionID: id });
        assert(
          same(s) &&
            s.agent === "coordinator" &&
            fingerprint(s.model) === t.model &&
            turns.get(id) === t,
        );
        const history = await session.context({ sessionID: id });
        assert(history.findLast((x) => x.type === "user")?.id === t.message);
      };
      async function consolidate(id, reports) {
        let sessionID = solSessions.get(id);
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
          solSessions.set(id, sessionID);
        }
        const q = { sessionID },
          input = JSON.stringify({ reports });
        assert(!solTurns.has(sessionID));
        solTurns.set(sessionID, input);
        try {
          const user = await session.prompt({ ...q, text: input });
          await session.wait(q, { signal: AbortSignal.timeout(90000) });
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
          const files = Object.fromEntries(
            ["main.mjs", "config.mjs"].map((name) => [
              name,
              readFileSync(join(directory, name), "utf8"),
            ]),
          );
          assert(hash(JSON.stringify(files)) === base);
          const [primary, variant] = t.model.split("@");
          const plan = {
            project,
            session: id,
            message: t.message,
            call: c.id,
            primary,
            variant,
            questions: input.questions,
            base,
          };
          const signature = sign(JSON.stringify(plan));
          audit({ action: "launch", plan });
          const r = await fetch(
            fixture?.controller ??
              "http://scripted-controller:8082/investigate",
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              redirect: "error",
              body: JSON.stringify({ plan, signature }),
              signal: AbortSignal.any([c.signal, AbortSignal.timeout(210000)]),
            },
          );
          audit({ action: "controller", session: id, status: r.status });
          assert(r.ok);
          const packet = await r.json();
          assert(packet.signature === sign(signature + packet.result));
          const { reports, task } = JSON.parse(packet.result);
          assert(
            reports.length === input.questions.length &&
              reports.every(
                (x, i) => x.uid && x.question === input.questions[i],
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
          const brief = await consolidate(id, reports);
          audit({
            action: "brief",
            task,
            session: id,
            sol: solSessions.get(id),
            brief,
          });
          await active(id, t);
          assert(!c.signal.aborted && t.state === "dispatch");
          t.state = "brief";
          verified.add(id);
          return { content: JSON.stringify({ task, ...brief }) };
        } catch (e) {
          if (fixture) fixture.log?.(String(e.stack));
          audit({ action: "blocked", session: id, stage: t?.state });
          if (t) t.state = "blocked";
          return { content: blocked };
        }
      }
      await ctx.tool.transform((editor) => {
        for (const x of editor.list()) editor.remove(x.id);
        editor.add({
          name: "investigate",
          input: {
            type: "object",
            properties: { questions },
            required: ["questions"],
            additionalProperties: false,
          },
          description:
            "Authorize two or three independent read-only pod searches. Return Sol's brief, citations and disagreements.",
          options: { permission: "investigate", codemode: false },
          execute,
        });
      });
      await session.hook("title", (e) => {
        e.result = "Sample investigation";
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
        const state = permitted(s, verified.has(e.sessionID));
        if (state === "plan") verified.delete(e.sessionID);
        turns.set(e.sessionID, {
          message: e.messageID,
          state,
        });
      });
      await session.hook("context", (e) => {
        const t = turns.get(e.sessionID);
        if (e.agent !== "coordinator" || t?.state !== "plan") e.tools = {};
      });
      await session.hook("http.request", async (e) => {
        const id = e.sessionID,
          t = turns.get(id),
          r = e.request;
        let stage = "model";
        e.response = error(
          t?.state === "blocked" ? blocked : "Route or authority denied.",
        );
        try {
          assert(
            e.kind === "primary" &&
              e.model.providerID === "openai" &&
              ["gpt-6.3-astra", sol].includes(e.model.id),
          );
          stage = "subscription endpoint";
          assert(
            r.method === "POST" &&
              r.url === (fixture?.url ?? subscription) &&
              !r.headers.has("x-api-key") &&
              !r.headers.has("api-key"),
          );
          if (!fixture) {
            stage = "OAuth";
            const link = await ctx.integration.connection.active("openai");
            assert(
              link?.type === "credential" &&
                link.method === "oauth" &&
                !link.status,
            );
            stage = "subscription authorization";
            assert(
              link.id &&
                r.headers.has("authorization") &&
                r.headers.get("thread-id") === id &&
                r.headers.get("x-client-request-id") === id &&
                !r.headers.has("content-encoding"),
            );
            stage = "eligible subscription model";
            const source = (
              await ctx.provider.list({ location: { directory } })
            ).data.find((x) => x.id === "openai");
            const selected = (
              await ctx.model.list({ location: { directory } })
            ).data.find(
              (x) => x.providerID === "openai" && x.id === e.model.id,
            );
            assert(
              source?.settings?.transport === "http" &&
                !("apiKey" in source.settings) &&
                selected?.enabled &&
                selected.modelID === e.model.id &&
                selected.cost.length === 0 &&
                selected.settings?.compaction?.type === "summary" &&
                !("apiKey" in selected.settings) &&
                !Object.keys(source.headers ?? {}).some((x) =>
                  /^(authorization|x-api-key|api-key)$/i.test(x),
                ),
            );
          }
          stage = "body";
          const b = await r.clone().json();
          assert(
            b.model === e.model.id &&
              b.stream &&
              !b.previous_response_id &&
              !b.conversation &&
              !b.background,
          );
          stage = "storage";
          if (!fixture) assert(b.store === false);
          stage = "agent";
          if (e.agent === "sol") {
            assert(
              e.model.id === sol &&
                solTurns.has(id) &&
                !b.tools?.length &&
                b.input.at(-1).content[0].text === solTurns.get(id),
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
                b.tools?.length === 1 && b.tools[0].name === "investigate",
              );
              t.state = "planning";
            } else {
              assert(!b.tools?.length);
              if (t.state === "brief")
                assert(
                  b.input.at(-1).type === "function_call_output" &&
                    b.input.at(-1).call_id === t.call.call_id,
                );
              t.state = "answered";
            }
          }
          audit({
            action: "send",
            id,
            agent: e.agent,
            model: fingerprint(e.model),
            state: t?.state,
          });
          e.request = new Request(r, { redirect: "error" });
          if (e.agent === "coordinator") requests.set(e.request, t);
          delete e.response;
        } catch (err) {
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
        if (e.agent === "coordinator" && response.ok) {
          if (
            !t ||
            turns.get(e.sessionID) !== t ||
            t.model !== fingerprint(e.model)
          ) {
            e.response = error("Stale primary turn. No answer released.");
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
          const ready = await planning(response);
          assert(
            turns.get(e.sessionID) === t && t.model === fingerprint(e.model),
          );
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
