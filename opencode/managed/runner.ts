import { resolve } from "node:path";
import assert from "node:assert/strict";
import type { startServer, Role } from "./server.js";
import { model } from "./server.js";
export type Site = Awaited<ReturnType<typeof startServer>>;
export type Worker = { id: string; role: Role; effort: string; scope?: string };
export type Endpoint = Pick<Site, "api" | "managed">;
export interface Runner {
  readonly pods?: boolean;
  readonly database?: string;
  finish?(w: Worker): Promise<void>;
  start(w: Worker): Promise<void>;
  followUp(w: Worker, id: string, text: string): Promise<void>;
  status(w: Worker): Promise<string>;
  result(w: Worker, id: string): Promise<{ id: string; text: string }>;
  cancel(w: Worker): Promise<void>;
  cleanup(w: Worker): Promise<void>;
}
export class Local implements Runner {
  constructor(readonly site: Endpoint) {}
  get api() {
    return this.site.api;
  }
  async start(w: Worker) {
    const permissions =
      w.role === "flash" && w.scope
        ? w.scope.startsWith("blob:")
          ? [{ action: "*", resource: "*", effect: "deny" as const }]
          : [
              { action: "*", resource: "*", effect: "deny" as const },
              {
                action: "read",
                resource: "*" + w.scope,
                effect: "allow" as const,
              },
            ]
        : undefined;
    const s = await this.api.session.create({
      permissions,
      location: this.site.managed,
      id: w.id,
      agent: w.role,
      title: w.role,
      model: model(w.role, w.effort),
    });
    assert.equal(s.id, w.id);
    await this.status(w);
  }
  async status(w: Worker) {
    const s = await this.api.session.get({ sessionID: w.id });
    const expected = model(w.role, w.effort);
    assert(
      !s.parentID &&
        resolve(s.location.directory) ===
          resolve(this.site.managed.directory) &&
        s.agent === w.role &&
        s.model?.id === expected.id &&
        s.model.providerID === expected.providerID &&
        (!expected.variant || s.model.variant === expected.variant),
      "wrong identity",
    );
    return (await this.api.session.active())[w.id]
      ? "active"
      : (s.outcome ?? "ready");
  }
  async followUp(w: Worker, id: string, text: string) {
    await this.status(w);
    const receipt = await this.api.session.prompt({
      sessionID: w.id,
      id,
      text,
    });
    assert.equal(receipt.id, id);
  }
  async result(w: Worker, id: string) {
    const q = { sessionID: w.id };
    await this.api.experimental.session.wait(q, {
      signal: AbortSignal.timeout(20000),
    });
    await this.status(w);
    const history = await this.api.session.context(q);
    const i = history.findIndex((m) => m.type === "user" && m.id === id);
    assert(i >= 0, "unconfirmed delivery");
    const turn = history.slice(i + 1);
    assert(
      !turn.some((m) => m.type === "user" || m.type === "synthetic"),
      "ambiguous delivery",
    );
    const msg = turn.filter((m) => m.type === "assistant").at(-1);
    const expected = model(w.role, w.effort);
    assert(
      msg &&
        msg.agent === w.role &&
        msg.model.id === expected.id &&
        msg.model.providerID === expected.providerID &&
        (!expected.variant || msg.model.variant === expected.variant),
      "wrong assistant",
    );
    assert(msg.finish === "stop", JSON.stringify(msg.error));
    return {
      id: msg.id,
      text: msg.content
        .filter((c) => c.type === "text")
        .map((c) => c.text)
        .join(""),
    };
  }
  async cancel(w: Worker) {
    await this.api.session.interrupt({ sessionID: w.id });
  }
  async cleanup(w: Worker) {
    await this.api.session.remove({ sessionID: w.id });
  }
}
