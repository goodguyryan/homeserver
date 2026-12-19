import assert from "node:assert/strict";
import type { Control } from "./control.js";
import { grant } from "./control.js";
import {
  base,
  edit,
  parse,
  snapshot,
  verify,
  type Inspect,
} from "./project.js";
import { files, findings, validateBrief } from "./routing.js";

export interface Work {
  task: string;
  revision: string;
  files: string[];
  targets: string[];
  command: string;
  explore: (c: Control, count: number) => Promise<void>;
  instruction: (file: string) => object;
  apply: (dir: string, owner: string, change: unknown) => void;
  integrate?: (dir: string, file: string, content: string) => void;
  inspect: Inspect;
  check: (dir: string, command: string) => ReturnType<typeof verify>;
  review: object;
}

export function ports(root: string, request: string): Work | undefined {
  const goal = parse(request);
  if (!goal) return;
  return {
    task: "ports",
    revision: base(root),
    files,
    targets: goal.targets,
    command: "check-ports",
    instruction: () => ({ port: goal.port }),
    apply(dir, file, change) {
      assert(change && typeof change === "object");
      assert.deepEqual(Object.keys(change).sort(), ["file", "port"]);
      edit(dir, file, change as Parameters<typeof edit>[2]);
    },
    inspect: snapshot,
    check: (dir, command) => verify(dir, goal, command),
    review: goal,
    async explore(c, count) {
      for (let i = 0; i < count; i++)
        await c.authorise("explorer" + i, grant("flash", files[i % 2]));
      const reports = await Promise.all(
        Array.from({ length: count }, async (_, i) => {
          const index = i % 2;
          const reply = await c.ask("explorer" + i, "explore/" + i, {
            action: "explore",
            index,
            file: files[index],
          });
          const r = JSON.parse(reply.text);
          assert(
            r.cite === findings[index].cite &&
              r.port === findings[index].port &&
              /^[a-f0-9-]{36}$/.test(r.marker),
          );
          return reply.text;
        }),
      );
      const brief = validateBrief(
        (await c.ask("sol", "brief", { action: "brief", reports })).text,
      );
      await c.decision("resolve", { brief, criteria: c.current().criteria });
    },
  };
}
