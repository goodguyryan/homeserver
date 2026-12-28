// Standalone OpenCode 2.6.1 server plugin. Only install in a dedicated
// managed location. No SDK credential.resolve, proxy, fetch or token export.
import { createHash } from "node:crypto";

const string = { type: "string" } as const;
export const guardRPC = {
  id: "managed.guard",
  methods: {
    ready: { input: string, output: string },
    submit: { input: string, output: string },
    receipt: { input: string, output: string },
    failure: { input: string, output: string },
  },
  events: {},
} as const;
export const subscriptionBase = "https://chatgpt.com/backend-api/codex";
export type Ticket = {
  session: string;
  id: string;
  role: "astra" | "sol";
  effort: string;
  binding: string;
  prompt: string;
  expires: number;
};
type Event = {
  sessionID: string;
  agent: string;
  kind: string;
  model: { providerID: string; id: string; variant?: string };
};
type Hooks = {
  context: { tools: Record<string, unknown> };
  title: { result?: string };
  retry: { decision: { retry: boolean } };
  "experimental.ws.handshake": { url: string };
  "experimental.ws.send": { frame: string };
  "http.request": Event & { request: Request; response?: Response };
  "http.response": Event & { request: Request; response: Response };
};
type Context = {
  integration: {
    connection: {
      active(
        id: string,
      ): Promise<
        | { id?: string; type: string; method?: string; status?: unknown }
        | undefined
      >;
    };
  };
  session: {
    hook<K extends keyof Hooks>(
      key: K,
      handler: (e: Hooks[K]) => void | Promise<void>,
    ): Promise<unknown>;
    prompt(input: {
      sessionID: string;
      id: string;
      text: string;
    }): Promise<{ id: string }>;
  };
  rpc: {
    register(
      spec: typeof guardRPC,
      methods: Record<
        keyof typeof guardRPC.methods,
        (x: string) => Promise<string>
      >,
    ): Promise<unknown>;
  };
};
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
function valid(ok: unknown): asserts ok {
  if (!ok) throw Error("managed turn denied");
}
function loopback(base: string) {
  return /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/subscription\/v1$/.test(base);
}
export async function inspectWire(
  e: Hooks["http.request"],
  ticket: Ticket,
  base = subscriptionBase,
) {
  const r = e.request;
  const astra = ticket.role === "astra";
  const id = astra ? "gpt-6.3-astra" : "gpt-6.2-sol";
  valid(
    (base === subscriptionBase || loopback(base)) &&
      e.kind === "primary" &&
      e.sessionID === ticket.session &&
      e.agent === ticket.role &&
      e.model.providerID === "openai" &&
      e.model.id === id &&
      e.model.variant === (astra ? ticket.effort : "default") &&
      r.method === "POST" &&
      r.url === base + "/responses" &&
      !r.signal.aborted &&
      !r.headers.has("x-api-key") &&
      !r.headers.has("api-key") &&
      !r.headers.has("content-encoding") &&
      r.headers.has("authorization") &&
      r.headers.get("content-type")?.startsWith("application/json"),
  );
  const raw = await r.clone().text();
  valid(Buffer.byteLength(raw) <= 131072);
  const body = JSON.parse(raw);
  const last = body.input?.at(-1);
  valid(
    body.model === id &&
      body.stream === true &&
      body.store === false &&
      (astra
        ? body.reasoning?.effort === ticket.effort
        : body.reasoning === undefined) &&
      !body.previous_response_id &&
      !body.conversation &&
      !body.background &&
      (body.tools === undefined ||
        (Array.isArray(body.tools) && !body.tools.length)) &&
      last?.role === "user" &&
      last.content?.length === 1 &&
      last.content[0].type === "input_text" &&
      digest(last.content[0].text) === ticket.prompt &&
      Date.now() < ticket.expires,
  );
  return digest(raw);
}

// Test origin is supplied only by the disposable server at plugin load.
// No RPC, environment setting or request can select a destination.
export type Release = (
  ticket: Ticket,
  wire: string,
  account: string,
) => Promise<boolean>;
export function nativeGuard(fixture?: string, release?: Release) {
  if (fixture !== undefined) valid(loopback(fixture));
  valid(!(fixture && release));
  const route = fixture ? "loopback" : release ? "subscription" : "sealed";
  return {
    id: guardRPC.id,
    async setup(ctx: Context) {
      type Turn = {
        ticket: Ticket;
        state: "armed" | "checking" | "sent" | "answered" | "denied";
        wire?: string;
        status?: number;
      };
      const turns = new Map<string, Turn>();
      const used = new Set<string>();
      await ctx.session.hook("context", (e) => {
        e.tools = {};
      });
      await ctx.session.hook("title", (e) => {
        e.result = "Managed";
      });
      await ctx.session.hook("retry", (e) => {
        e.decision = { retry: false };
      });
      await ctx.session.hook("experimental.ws.handshake", (e) => {
        e.url = "invalid:";
      });
      await ctx.session.hook("experimental.ws.send", (e) => {
        e.frame = "";
      });
      await ctx.session.hook("http.request", async (e) => {
        // Set a terminal denial before parsing or awaiting anything. Exceptions
        // in plugin hooks alone are not a reliable way to stop delivery.
        e.response = new Response("managed turn denied", { status: 403 });
        const turn = turns.get(e.sessionID);
        if (!turn) return;
        if (turn.state !== "armed") {
          turn.state = "denied";
          return;
        }
        turn.state = "checking";
        try {
          const wire = await inspectWire(e, turn.ticket, fixture);
          if (release) {
            const link = await ctx.integration.connection.active("openai");
            valid(
              link?.type === "credential" &&
                link.method === "oauth" &&
                !link.status &&
                link.id &&
                e.request.headers.get("originator") === "opencode" &&
                e.request.headers.has("chatgpt-account-id"),
            );
            valid(await release(turn.ticket, wire, digest(link.id)));
          }
          valid(
            (fixture || release) &&
              Date.now() < turn.ticket.expires &&
              !e.request.signal.aborted &&
              turns.get(e.sessionID) === turn &&
              turn.state === "checking",
          );
          e.request = new Request(e.request, { redirect: "error" });
          turn.wire = wire;
          turn.state = "sent";
          delete e.response;
        } catch {
          turn.state = "denied";
        }
      });
      await ctx.session.hook("http.response", (e) => {
        const turn = turns.get(e.sessionID);
        if (turn?.state === "sent") turn.status = e.response.status;
        if (turn)
          turn.state =
            turn.state === "sent" &&
            e.response.ok &&
            !e.response.redirected &&
            e.request.url === (fixture ?? subscriptionBase) + "/responses" &&
            // OpenCode 2.6.1 can wrap the response in a new Response
            // without a URL. Still require the pinned request, redirect
            // rejection, and an exact match for any reported final URL.
            e.request.redirect === "error" &&
            (e.response.url === "" || e.response.url === e.request.url)
              ? "answered"
              : "denied";
      });
      await ctx.rpc.register(guardRPC, {
        async ready() {
          return route;
        },
        async submit(raw) {
          valid((fixture || release) && Buffer.byteLength(raw) <= 32768);
          const { ticket: t, text }: { ticket: Ticket; text: string } =
            JSON.parse(raw);
          valid(
            ["astra", "sol"].includes(t.role) &&
              ["low", "medium", "high"].includes(t.effort) &&
              /^ses_[a-f0-9]{32}$/.test(t.session) &&
              /^msg_[a-f0-9]{32}$/.test(t.id) &&
              /^[a-f0-9]{64}$/.test(t.binding) &&
              Number.isSafeInteger(t.expires) &&
              Date.now() < t.expires &&
              t.expires <= Date.now() + 30000 &&
              !turns.has(t.session) &&
              !used.has(t.id) &&
              t.prompt === digest(text) &&
              text.startsWith("P2:"),
          );
          used.add(t.id);
          turns.set(t.session, { ticket: t, state: "armed" });
          const result = await ctx.session.prompt({
            sessionID: t.session,
            id: t.id,
            text,
          });
          valid(result.id === t.id);
          return t.id;
        },
        async failure(raw) {
          const { session, id } = JSON.parse(raw),
            turn = turns.get(session);
          valid(turn && turn.ticket.id === id);
          return turn.status ? "HTTP " + turn.status : turn.state;
        },
        async receipt(raw) {
          const { session, id } = JSON.parse(raw),
            turn = turns.get(session);
          valid(turn && turn.ticket.id === id);
          turns.delete(session);
          valid(turn.state === "answered" && turn.wire);
          return JSON.stringify({
            ticket: turn.ticket,
            wire: turn.wire,
            route,
          });
        },
      });
    },
  };
}
export default nativeGuard();
