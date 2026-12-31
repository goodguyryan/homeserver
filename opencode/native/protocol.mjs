import assert from "node:assert/strict";

// Production exposes only the operator-approved ChatGPT token-sharing route.
// The second adapter is available exclusively on the scripted loopback server.
export const subscription = "https://api.openai.com/v1/responses";
export function routes(fixture) {
  if (fixture)
    assert(
      /^http:\/\/127\.0\.0\.1:\d+\/subscription\/v1\/responses$/.test(
        fixture.url,
      ),
    );
  const authorized = new Map([
    ["openai", { url: fixture?.url ?? subscription, adapter: responses }],
  ]);
  if (fixture?.chat)
    authorized.set("deepseek", {
      url: new URL("/deepseek/v1/chat/completions", fixture.url).href,
      adapter: chat,
    });
  return authorized;
}

export async function authorize(ctx, directory, route, e, stage) {
  const { sessionID: id, request: r, model } = e;
  stage("provider has no authorized route");
  assert(route);
  stage("subscription endpoint");
  assert(
    r.method === "POST" &&
      r.url === route.url &&
      !r.headers.has("x-api-key") &&
      !r.headers.has("api-key"),
  );
  if (route.url === subscription) {
    stage("OAuth");
    const link = await ctx.integration.connection.active(model.providerID);
    assert(
      link?.type === "credential" && link.method === "oauth" && !link.status,
    );
    stage("subscription authorization");
    assert(
      link.id &&
        r.headers.has("authorization") &&
        r.headers.get("thread-id") === id &&
        r.headers.get("x-client-request-id") === id &&
        !r.headers.has("content-encoding"),
    );
    stage("eligible subscription model");
    const source = (
      await ctx.provider.list({ location: { directory } })
    ).data.find((x) => x.id === model.providerID);
    const selected = (
      await ctx.model.list({ location: { directory } })
    ).data.find(
      (x) => x.providerID === model.providerID && x.id === e.model.id,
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
  stage("incompatible request or model");
  const b = await r.clone().json();
  assert(b.model === model.id && b.stream === true);
  if (route.url === subscription) assert(b.store === false);
  return route.adapter.read(b);
}

const events = (s) =>
  s
    .split(/\r?\n/)
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .filter((l) => l !== "[DONE]")
    .map((l) => JSON.parse(l));
const stream = (body) =>
  new Response(body, { headers: { "content-type": "text/event-stream" } });
async function buffered(response, limit) {
  const reader = response.body.getReader(),
    chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      assert(size <= limit);
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks).toString("utf8");
}

const responses = {
  read(b) {
    assert(!b.previous_response_id && !b.conversation && !b.background);
    const last = b.input.at(-1);
    return {
      tools: (b.tools ?? []).map((x) => x.name),
      user: last?.role === "user" ? last.content[0].text : undefined,
      output: last?.type === "function_call_output" ? last.call_id : undefined,
      result: last?.output,
    };
  },
  async answer(response) {
    const body = await buffered(response, 4 * 1024 * 1024);
    const done = events(body).filter((e) => e.type === "response.completed");
    assert(
      done.length === 1 &&
        done[0].response.status === "completed" &&
        done[0].response.output.some((x) => x.type === "message") &&
        !done[0].response.output.some((x) => x.type === "function_call"),
    );
    return stream(body);
  },
  async plan(response, validate, name = "investigate") {
    const frames = events(await buffered(response, 1048576));
    const terminal = frames.filter((e) => e.type === "response.completed");
    assert.equal(terminal.length, 1);
    const completed = terminal[0].response;
    const calls = frames.filter(
      (e) =>
        e.type === "response.output_item.done" &&
        e.item.type === "function_call",
    );
    assert(completed?.status === "completed" && calls.length === 1);
    const item = calls[0].item;
    assert(item.name === name && item.call_id && item.id);

    const q = validate(item.arguments);
    const event = (type, data) =>
      "event: " +
      type +
      "\ndata: " +
      JSON.stringify({ type, ...data }) +
      "\n\n";
    const base = {
      id: completed.id,
      model: completed.model,
      created_at: completed.created_at,
      object: "response",
    };
    const call = {
      type: "function_call",
      name,
      id: item.id,
      call_id: item.call_id,
      arguments: JSON.stringify(name === "investigate" ? { questions: q } : q),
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

    return { stream: stream(body), call };
  },
};

// OpenAI-compatible Chat Completions. Assemble fragmented tool arguments,
// then replay only the single validated call. Never surface planning prose.
const chat = {
  read(b) {
    const last = b.messages.at(-1);
    return {
      tools: (b.tools ?? []).map((x) => x.function.name),
      user: last.role === "user" ? last.content : undefined,
      output: last.role === "tool" ? last.tool_call_id : undefined,
      result: last.content,
    };
  },
  async answer(response) {
    const body = await buffered(response, 4 * 1024 * 1024);
    const choices = chatChoices(events(body), "stop");
    assert(
      !choices.some((c) => c.delta.tool_calls) &&
        choices.some((c) => c.delta.content),
    );
    return stream(body);
  },
  async plan(response, validate, name = "investigate") {
    const frames = events(await buffered(response, 1048576));
    const parts = chatChoices(frames, "tool_calls").flatMap(
      (c) => c.delta.tool_calls ?? [],
    );
    const [first, ...rest] = parts;
    assert(
      first?.id &&
        first.type === "function" &&
        first.function.name === name &&
        parts.every((p) => p.index === 0) &&
        rest.every((p) => !p.id && !p.function.name),
    );
    const parsed = validate(
      parts.map((p) => p.function.arguments ?? "").join(""),
    );
    const args = JSON.stringify(
      name === "investigate" ? { questions: parsed } : parsed,
    );
    const call = { call_id: first.id, arguments: args };
    const tool = {
      index: 0,
      type: "function",
      id: first.id,
      function: { name, arguments: args },
    };
    const { id, model, created } = frames[0];
    const chunk = (delta, finish_reason) =>
      "data: " +
      JSON.stringify({
        id,
        model,
        created,
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta, finish_reason }],
      }) +
      "\n\n";
    return {
      call,
      stream: stream(
        chunk({ role: "assistant", tool_calls: [tool] }, null) +
          chunk({}, "tool_calls") +
          "data: [DONE]\n\n",
      ),
    };
  },
};
function chatChoices(frames, finish) {
  const choices = frames.flatMap((f) => f.choices);
  assert(
    choices.every((c) => c.index === 0) &&
      choices.at(-1)?.finish_reason === finish &&
      choices.slice(0, -1).every((c) => !c.finish_reason),
  );
  return choices;
}
