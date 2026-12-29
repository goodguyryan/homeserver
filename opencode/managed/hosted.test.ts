import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { join } from "node:path";
import { Fleet } from "./fleet.js";
import { Hosted, serve } from "./hosted.js";
import { home } from "./server.js";
import { greeting } from "./fixture.js";

test("authenticated page rejects ordinary chat, cross-origin requests and disabled admissions", async (t) => {
  const root = home(),
    f = new Fleet(
      join(root, "db"),
      {
        async list() {
          return [];
        },
        async create() {
          throw Error("unexpected");
        },
        async remove() {
          throw Error("unexpected");
        },
        async deliver() {
          throw Error("unexpected");
        },
      },
      "unused",
    );
  const app = new Hosted(root, f);
  await app.tick();
  const origin = "https://fixture.example.invalid";
  const server = serve(app, "dummy", origin);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    f.ledger.close();
  });
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const url = "http://127.0.0.1:" + addr.port + "/managed/";
  const headers = {
    authorization: "Basic " + Buffer.from("opencode:dummy").toString("base64"),
  };
  const post = async (path: string, request: string, site = origin) =>
    fetch(url + path, {
      method: "POST",
      headers: {
        ...headers,
        "content-type": "application/json",
        origin: site,
        "x-fixture": "scripted",
      },
      body: JSON.stringify({
        request,
        mode: "normal",
        effort: "medium",
        checked: true,
      }),
    });
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url + "status")).status, 401);
  assert.equal((await fetch(url + "development")).status, 401);
  const live = await (await fetch(url + "development", { headers })).json();
  assert.equal(live.enabled, false);
  assert.deepEqual(live.profiles, []);
  assert.deepEqual(live.jobs, []);
  assert.equal(live.budget.flashMonthlyLimitFen, null);
  assert(!("headroom" in live.budget));
  assert.equal(live.budget.reason, "Funding unverified");
  assert.equal((await post("development/submit", greeting)).status, 409);
  assert.equal(
    (
      await fetch(url + "development/submit", {
        method: "POST",
        headers: {
          ...headers,
          origin,
          "content-type": "application/json",
          "x-managed": "development",
        },
        body: JSON.stringify({ objective: "Change the port" }),
      })
    ).status,
    409,
  );
  assert.match(
    await (await fetch(url, { headers })).text(),
    /Greeting fixture/,
  );
  assert.equal((await post("submit", greeting)).status, 409);
  assert.equal(
    (await post("enable", "", "https://elsewhere.example.invalid")).status,
    409,
  );
  assert.equal((await post("enable", "")).status, 200);
  assert.equal((await post("submit", "Tell me about this file")).status, 409);
  assert.equal(
    (await post("submit", greeting.replace("Welcome", "Anything"))).status,
    409,
  );
  assert.equal((await post("submit", greeting)).status, 200);
  assert.equal((await post("pause", "")).status, 200);
  assert(!f.enabled);
  assert.equal(app.status().jobs.length, 1);
  assert.equal(f.ledger.exposure(), 0);
});

import { runInNewContext } from "node:vm";
import { readFileSync } from "node:fs";
import { checkedResolution, checkedCorrection } from "./resolution.js";

test("resolution requires an explicit Astra decision bound to the disagreement", () => {
  const ref = "a".repeat(64),
    good = {
      reference: ref,
      decision: "proceed",
      resolution: "Retain the agreed scope",
    };
  assert.equal(checkedResolution(good, ref), good.resolution);
  for (const v of [
    {},
    { ...good, decision: "stop" },
    { ...good, reference: "b".repeat(64) },
    { ...good, resolution: " " },
    { ...good, approve: true },
  ]) {
    assert.throws(() => checkedResolution(v, ref));
  }
});

test("switching registered revisions isolates unsent goals, including after a refresh", async () => {
  class Element {
    value = "";
    selectedIndex = 0;
    length = 0;
    disabled = false;
    onchange = () => {};
    onclick = () => {};
    focus() {}
    setAttribute() {}
    append() {
      this.length++;
    }
    replaceChildren() {
      this.length = 0;
    }
  }
  const fields = new Map<string, Element>();
  const field = (id: string) => {
    if (!fields.has(id)) fields.set(id, new Element());
    return fields.get(id)!;
  };
  let refresh!: () => Promise<void>;
  let writes = 0;
  const status = {
    live: { available: true },
    budget: { held: 0, actual: 0 },
    profiles: ["port-loader", "labels"].map((repo, n) => ({
      repo,
      base: String(n),
      paths: ["example.mjs"],
      test: "test.mjs",
      mode: "development",
    })),
    drafts: [],
    jobs: [],
  };
  runInNewContext(
    readFileSync(new URL("../ui/app.js", import.meta.url), "utf8"),
    {
      document: {
        querySelector: field,
        createElement: () => new Element(),
        createDocumentFragment: () => new Element(),
      },
      fetch: async (_path: string, init?: { method: string }) => {
        if (init?.method === "POST") writes++;
        return { ok: true, json: async () => structuredClone(status) };
      },
      setInterval(fn: typeof refresh, delay: number) {
        if (delay === 3000) refresh = fn;
      },
    },
  );
  await refresh();
  field("#reasoning").value = "high";
  field("#example").onclick();
  const change = (n: number) => {
    field("#profile").selectedIndex = n;
    field("#profile").onchange();
  };
  change(1);
  assert.equal(field("#objective").value, "");
  assert.equal(field("#criteria").value, "");
  assert(field("#submitLive").disabled);
  field("#objective").value = "Remove duplicate labels";
  change(0);
  assert.match(field("#objective").value, /port validation/);
  change(1);
  await refresh();
  assert.equal(field("#objective").value, "Remove duplicate labels");
  assert.equal(writes, 0);
});

test("a refusal requires specific Astra instructions for that exact candidate before a correction", () => {
  const reference = "a".repeat(64),
    answer = {
      reference,
      decision: "correct",
      instructions: "Handle empty strings",
    };
  assert.equal(checkedCorrection(answer, reference), answer.instructions);
  for (const value of [
    {},
    { ...answer, decision: "stop" },
    { ...answer, reference: "b".repeat(64) },
    { ...answer, instructions: " " },
    { ...answer, instructions: "x".repeat(513) },
    { ...answer, approve: true },
  ])
    assert.throws(() => checkedCorrection(value, reference));
});
