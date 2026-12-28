import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdirSync, readFileSync } from "node:fs";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { Fleet } from "./fleet.js";
import { fixture, greeting } from "./fixture.js";
import { repository } from "./repository.js";
import { manage } from "./workflow.js";
import { exportCandidate } from "./entry.js";
import { body } from "./contract.js";
import { Desk } from "./desk.js";

export class Hosted {
  private running = new Set<string>();
  constructor(
    readonly root: string,
    readonly fleet: Fleet,
    readonly desk = new Desk(fleet),
  ) {}
  submit(request: string, effort: string, mode: string) {
    assert(
      request === greeting &&
        ["low", "medium", "high"].includes(effort) &&
        ["normal", "corrections", "queue"].includes(mode),
      "fixture only",
    );
    assert(
      this.fleet.ready &&
        this.fleet.enabled &&
        this.fleet.db.all("SELECT id FROM jobs WHERE finished IS NULL").length <
          8,
      "paused or busy",
    );
    const id = randomUUID();
    this.fleet.db.run(
      "INSERT INTO jobs VALUES(?,?,?,?,NULL,NULL)",
      id,
      effort,
      mode,
      Date.now(),
    );
    return id;
  }
  async tick() {
    const f = this.fleet;
    await f.reconcile();
    this.desk.tick();
    if (!f.ready) return;
    for (const job of f.db.all(
      "SELECT * FROM jobs WHERE finished IS NULL ORDER BY rowid",
    )) {
      const id = String(job.id);
      if (this.running.has(id)) continue;
      if (Date.now() - Number(job.started) > 600000) {
        f.stop(id, "deadline");
        continue;
      }
      if (!f.enabled) continue;
      this.running.add(id);
      this.run(id, String(job.effort), job.mode === "queue")
        .catch((e) => {
          const reason =
            e instanceof Error ? e.message.split("\n")[0] : "failure";
          console.error(
            id,
            "stopped",
            /^[a-zA-Z ]{1,60}$/.test(reason) ? reason : "validation failed",
          );
          f.stop(id, "blocked");
        })
        .finally(() => this.running.delete(id));
    }
  }
  private async run(id: string, effort: string, trial: boolean) {
    const f = this.fleet;
    assert(/^[a-f0-9-]{36}$/.test(id));
    const root = join(this.root, id);
    mkdirSync(root, { recursive: true });
    const work = repository(root, fixture(this.root), ["greet.mjs"], greeting);
    work.task = id;
    work.apply = work.check = () => {
      throw Error("controller fallback disabled");
    };
    const result = await manage(
      root,
      undefined,
      greeting,
      effort,
      f.runner(1, trial),
      work,
    );
    assert(result.state === "accepted");
    exportCandidate(root, result.digest, join(root, "out"));
    f.db.tx(() => {
      f.db.run("UPDATE jobs SET finished=? WHERE id=?", Date.now(), id);
      for (const w of f.db.all("SELECT id FROM workers WHERE task=?", id))
        f.finish(String(w.id));
    });
  }
  status() {
    const f = this.fleet;
    const jobs = f.db
      .all(
        "SELECT j.*,t.base,t.digest,t.state FROM jobs j LEFT JOIN tasks t ON j.id=t.task ORDER BY started DESC LIMIT 30",
      )
      .map((j) => {
        const artifacts =
          j.state === "accepted" && j.finished && !j.error
            ? ["candidate.diff", "PR.md"].map((file) =>
                readFileSync(join(this.root, String(j.id), file), "utf8"),
              )
            : undefined;
        return {
          ...j,
          state: j.state,
          finished: j.finished,
          error: j.error,
          workers: f.db.all(
            "SELECT role,name,uid,gb,phase,created,admitted,observed,released,node,image,terminal,(SELECT count(*) FROM deliveries WHERE session=l.session AND received IS NOT NULL) AS receipts FROM leases l WHERE task=? ORDER BY rowid",
            j.id,
          ),
          checks: f.db
            .all("SELECT result FROM verdicts WHERE task=?", j.id)
            .map((v) => JSON.parse(String(v.result))),
          attempts: f.db.all(
            "SELECT number,worker,state FROM attempts WHERE task=?",
            j.id,
          ),
          artifacts,
        };
      });
    return {
      enabled: f.enabled,
      ready: f.ready,
      fault: f.fault ? "reconciliation blocked" : "",
      allocatedGB: f
        .leases("phase NOT IN ('queued','released')")
        .reduce((s, l) => s + l.gb, 0),
      simulatedFen: f.ledger.exposure(),
      jobs,
    };
  }
}
export function serve(host: Hosted, password: string, origin: string) {
  assert(
    password &&
      (origin === "tailscale" || /^https:\/\/[a-z0-9.-]+$/.test(origin)),
  );
  const expected = Buffer.from(
    "Basic " + Buffer.from("opencode:" + password).toString("base64"),
  );
  return createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
    const auth = Buffer.from(req.headers.authorization ?? "");
    if (auth.length !== expected.length || !timingSafeEqual(expected, auth))
      return res
        .writeHead(401, {
          "WWW-Authenticate": 'Basic realm="OpenCode scripted fixture"',
        })
        .end();
    try {
      const url = req.url?.replace(/^\/managed(?=\/|$)/, "") || "/";
      if (req.method === "GET" && ["/", "/app.js", "/app.css"].includes(url)) {
        const file = url === "/" ? "/index.html" : url;
        res
          .writeHead(200, {
            "Content-Type":
              (url === "/"
                ? "text/html"
                : url.endsWith(".js")
                  ? "text/javascript"
                  : "text/css") + "; charset=utf-8",
          })
          .end(readFileSync(new URL("../ui" + file, import.meta.url)));
        return;
      }
      let result;
      if (req.method === "GET" && url === "/status") result = host.status();
      else if (req.method === "GET" && url === "/development")
        result = host.desk.status();
      else {
        const site =
          origin === "tailscale" ? "https://" + req.headers.host : origin;
        if (origin === "tailscale")
          assert(/^https:\/\/opencode\.[a-z0-9-]+\.ts\.net$/.test(site));
        assert(
          req.method === "POST" &&
            req.headers.origin === site &&
            req.headers["content-type"] === "application/json" &&
            (url.startsWith("/development/")
              ? req.headers["x-managed"] === "development"
              : req.headers["x-fixture"] === "scripted"),
        );
        const data = await body(
          req,
          url.startsWith("/development/") ? 16384 : 4096,
        );
        const f = host.fleet;
        if (
          url === "/development/recover-plan" ||
          url === "/development/continue"
        ) {
          assert.deepEqual(Object.keys(data), ["id"]);
          result = {
            id: host.desk.recover(
              data.id,
              url.endsWith("/continue") ? "review" : "plan",
            ),
          };
        } else if (url === "/development/run")
          result = { id: host.desk.runLive(data) };
        else if (url === "/development/submit")
          result = { id: host.desk.submit(data) };
        else if (url === "/development/save")
          result = { draft: host.desk.save(data) };
        else if (url === "/development/discard") host.desk.discard(data.scope);
        else if (url === "/development/cancel") host.desk.close(data.id);
        else if (url === "/development/pause")
          host.desk.spend.stop("suspended");
        else if (url === "/development/resume") {
          assert(
            !f.db.one(
              "SELECT 1 FROM development WHERE state IN ('queued','running')",
            ),
          );
          assert(
            f.db.run(
              "UPDATE inference_policy SET state='paused' WHERE state='suspended'",
            ).changes,
          );
        } else if (url === "/development/disable")
          host.desk.spend.stop("disabled");
        else if (url === "/submit")
          result = { id: host.submit(data.request, data.effort, data.mode) };
        else if (url === "/resolve") {
          assert(data.confirmed === true);
          const l = f.db.one(
            "SELECT session FROM leases WHERE name=?",
            data.name,
          );
          assert(l);
          await f.resolveAbsent(String(l.session));
        } else if (url === "/cancel") {
          assert(
            f.db.one(
              "SELECT 1 FROM jobs WHERE id=? AND finished IS NULL",
              data.id,
            ),
          );
          f.stop(data.id, "cancelled");
        } else if (url === "/pause") f.pause();
        else if (url === "/enable") {
          assert(f.ready && data.checked === true && !f.fault);
          f.db.run("UPDATE switch SET enabled=1");
        } else throw Error("unknown action");
      }
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(result ?? {}));
    } catch {
      res.writeHead(409).end();
    }
  });
}
