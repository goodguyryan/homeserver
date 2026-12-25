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
