import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Ledger, gatewayRoute } from "./budget.js";
import { OpenCode } from "@opencode/client";

export const models = {
  astra: "openai/gpt-6.3-astra",
  sol: "openai/gpt-6.2-sol",
  flash: "deepseek/deepseek-flash",
};
export type Role = keyof typeof models | "developer" | "reviewer" | "tester";
export function model(role: Role, effort = "high") {
  const [providerID, id] =
    models[role === "astra" || role === "sol" ? role : "flash"].split("/");
  return { providerID, id, ...(role === "astra" ? { variant: effort } : {}) };
}
export function home() {
  return mkdtempSync(join(tmpdir(), "managed-"));
}
export function env(root: string) {
  return {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: root,
    USERPROFILE: root,
    APPDATA: root,
    LOCALAPPDATA: root,
    TMP: root,
    TEMP: root,
    TMPDIR: root,
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_DATA_HOME: join(root, "data"),
    XDG_STATE_HOME: join(root, "state"),
    XDG_CACHE_HOME: join(root, "cache"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(root, "empty"),
    GIT_TERMINAL_PROMPT: "0",
    HTTP_PROXY: "http://127.0.0.1:1",
    HTTPS_PROXY: "http://127.0.0.1:1",
    NO_PROXY: "127.0.0.1,localhost",
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_DISABLE_MODELS_FETCH: "1",
    OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
    OPENCODE_DISABLE_LSP_DOWNLOAD: "1",
    OPENCODE_DISABLE_CLAUDE_CODE: "1",
  };
}
export type Answer = string | { tool: string; args: Record<string, string> };
export type Request = {
  model: string;
  input?: unknown[];
  messages?: unknown[];
  reasoning?: { effort: string };
  tools?: unknown[];
};
function reply(res: ServerResponse, body: Request, answer: Answer) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const id = "call_" + randomUUID();
  const text = typeof answer === "string" ? answer : "";
  if (body.input) {
    const event = (type: string, data: object) =>
      res.write(
        "event: " +
          type +
          "\ndata: " +
          JSON.stringify({ type, ...data }) +
          "\n\n",
      );
    const response = {
      id: "resp_" + id,
      model: body.model,
      created_at: 1700000000,
      object: "response",
      status: "in_progress",
      output: [],
    };
    event("response.created", { response });
    const item =
      typeof answer === "string"
        ? { type: "message", id: "msg_" + id, role: "assistant", content: [] }
        : {
            type: "function_call",
            name: answer.tool,
            id: "fc_" + id,
            call_id: id,
            arguments: "",
          };
    event("response.output_item.added", { output_index: 0, item });
    const content = { type: "output_text", annotations: [], text };
    const info = { item_id: item.id, output_index: 0, content_index: 0 };
    if (typeof answer === "string") {
      event("response.content_part.added", {
        ...info,
        part: { ...content, text: "" },
      });
      event("response.output_text.delta", { ...info, delta: text });
      event("response.output_text.done", { ...info, text });
      event("response.content_part.done", { ...info, part: content });
    } else
      event("response.function_call_arguments.delta", {
        ...info,
        delta: JSON.stringify(answer.args),
      });
    const done = {
      ...item,
      status: "completed",
      ...(typeof answer === "string"
        ? { content: [content] }
        : { arguments: JSON.stringify(answer.args) }),
    };
    event("response.output_item.done", { output_index: 0, item: done });
    event("response.completed", {
      response: {
        ...response,
        status: "completed",
        output: [done],
        usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
      },
    });
  } else {
    const chunk = (delta: object, finish_reason: string | null) =>
      res.write(
        "data: " +
          JSON.stringify({
            id,
            object: "chat.completion.chunk",
            created: 1700000000,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          "\n\n",
      );
    chunk(
      {
        role: "assistant",
        ...(typeof answer === "string"
          ? { content: text }
          : {
              tool_calls: [
                {
                  id,
                  index: 0,
                  type: "function",
                  function: {
                    name: answer.tool,
                    arguments: JSON.stringify(answer.args),
                  },
                },
              ],
            }),
      },
      null,
    );
    chunk({}, typeof answer === "string" ? "stop" : "tool_calls");
    res.write("data: [DONE]\n\n");
  }
  res.end();
}
async function listen(server: ReturnType<typeof createServer>) {
  await new Promise<void>((ok, fail) =>
    server.once("error", fail).listen(0, "127.0.0.1", ok),
  );
  const addr = server.address();
  assert(addr && typeof addr !== "string");
  return addr.port;
}
export async function startServer(
  root: string,
  script: (b: Request) => Promise<Answer> | Answer,
  cap = 10000,
  ledgerPath = join(root, "budget.db"),
  guarded?: "loopback" | "sealed",
) {
  const ledger = new Ledger(ledgerPath, cap);
  const requests: Request[] = [];
  const key = randomUUID();
  const stub = createServer(async (req, res) => {
    try {
      if (req.method === "GET") {
        res
          .writeHead(200, { "content-type": "application/json" })
          .end('{"data":[]}');
        return;
      }
      assert(
        req.method === "POST" && req.headers.authorization === "Bearer " + key,
        "private endpoint only",
      );
      let raw = "";
      for await (const piece of req) raw += piece;
      const b: Request = JSON.parse(raw);
      requests.push(b);
      assert(
        Object.values(models).some((m) => m.endsWith("/" + b.model)),
        b.model,
      );
      const request = randomUUID(),
        route = gatewayRoute(req.url ?? "", b.model);
      // The scripted endpoint is the only billing authority in this offline universe.
      ledger.reserve(request, route, route === "stub-deepseek" ? 2 : 0);
      const answer = await script(b);
      ledger.settle(request, route === "stub-deepseek" ? 1 : 0);
      reply(res, b, answer);
    } catch (e) {
      if (!(e instanceof Error && e.message === "unknown or exhausted budget"))
        console.error(e);
      res.writeHead(400).end();
    }
  });
  const baseURL = "http://127.0.0.1:" + (await listen(stub));
  const socket = createServer(),
    port = await listen(socket);
  socket.close();
  const config = join(root, "config", "opencode");
  mkdirSync(config, { recursive: true });
  if (guarded) {
    const plugins = join(config, "plugins");
    mkdirSync(plugins, { recursive: true });
    writeFileSync(
      join(plugins, "managed.js"),
      `import { nativeGuard } from ${JSON.stringify(new URL("./nativeGuard.js", import.meta.url).href)};
      export default nativeGuard(${guarded === "loopback" ? JSON.stringify(baseURL + "/subscription/v1") : ""});`,
    );
  }
  const provider = (path: string) => ({
    settings: { apiKey: key, baseURL: baseURL + path, timeout: 5000 },
  });
  writeFileSync(
    join(config, "opencode.json"),
    JSON.stringify({
      providers: {
        openai: provider("/subscription/v1"),
        deepseek: provider("/deepseek/v1"),
      },
      policies: [
        { action: "provider.use", resource: "*", effect: "deny" },
        ...["openai", "deepseek"].map((resource) => ({
          action: "provider.use",
          resource,
          effect: "allow",
        })),
      ],
      model: models.astra,
      small_model: models.flash,
    }),
  );
  const project = (name: string, profile?: object) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    if (profile)
      writeFileSync(join(dir, "opencode.json"), JSON.stringify(profile));
    return { directory: dir };
  };
  const manifest = readFileSync(
    new URL("../../../k8s/apps/opencode.yml", import.meta.url),
    "utf8",
  );
  const phase1 = JSON.parse(
    manifest.split("opencode.json: |")[1].split("---")[0],
  );
  project(join("delegated", ".opencode"), phase1);
  const baseline = project(join("delegated", "sample")),
    normal = project("workspace");
  const agents = { ...phase1.agents };
  for (const role of [
    "astra",
    "sol",
    "flash",
    "developer",
    "reviewer",
    "tester",
  ] as Role[]) {
    agents[role] = {
      mode: "primary",
      model:
        role === "astra"
          ? models.astra
          : role === "sol"
            ? models.sol
            : models.flash,
      description: role,
      system:
        "Managed " +
        role +
        ". Use only assigned data. Return a structured result. Do not delegate.",
      permissions:
        role === "flash"
          ? [
              ...phase1.permissions,
              { action: "read", resource: "*README.md", effect: "allow" },
              { action: "read", resource: "*config.json", effect: "allow" },
            ]
          : phase1.permissions,
    };
  }
  const managed = project("private", {
    ...phase1,
    agents,
    ...(guarded
      ? {
          policies: [
            ...phase1.policies,
            { action: "plugin.use", resource: "*managed.js", effect: "allow" },
          ],
        }
      : {}),
  });
  const password = randomUUID();
  const binary = resolve(
    process.env.OPENCODE_TEST_BINARY ||
      "node_modules/@opencode/cli-" +
        (process.platform === "win32" ? "windows" : process.platform) +
        "-" +
        process.arch +
        "/bin/opencode" +
        (process.platform === "win32" ? ".exe" : ""),
  );
  const proc = spawn(
    binary,
    ["serve", "--hostname", "127.0.0.1", "--port", String(port)],
    {
      env: { ...env(root), OPENCODE_PASSWORD: password },
      cwd: root,
      windowsHide: true,
    },
  );
  let logs = "";
  proc.stderr.on("data", (x) => (logs += x));
  proc.stdout.on("data", (x) => (logs += x));
  proc.on("error", (e) => (logs += e));
  const stopped = new Promise<void>((done) => proc.once("close", () => done()));
  const close = () => {
    if (proc.exitCode === null) proc.kill();
    stub.close();
    stub.closeAllConnections();
    ledger.close();
  };
  const connection = {
    baseUrl: "http://127.0.0.1:" + port,
    headers: {
      authorization:
        "Basic " + Buffer.from("opencode:" + password).toString("base64"),
    },
  };
  const api = OpenCode.make(connection);
  try {
    for (let i = 0; i < 150; i++) {
      const info = await api.server.info().catch(() => null);
      if (info) {
        assert.match(info.version, /^v?2\.6\.1$/);
        break;
      }
      if (i === 149 || proc.exitCode !== null)
        throw Error(logs || "startup failed");
      await delay(100);
    }
    return {
      api,
      baseline,
      managed,
      normal,
      requests,
      ledger,
      close,
      stopped,
      connection,
      launch: (sessionID: string, prompt?: string) =>
        spawn(
          binary,
          [
            ...(prompt ? ["run"] : []),
            "--server",
            connection.baseUrl,
            "--session",
            sessionID,
            ...(prompt ? [prompt] : []),
          ],
          {
            cwd: managed.directory,
            env: { ...env(root), OPENCODE_PASSWORD: password },
            stdio: prompt ? "pipe" : "inherit",
            windowsHide: !!prompt,
          },
        ),
    };
  } catch (e) {
    close();
    throw e;
  }
}
