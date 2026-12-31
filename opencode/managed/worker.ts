import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { body, Session } from "./contract.js";

const { POD_UID, GENERATION, ROLE } = process.env;
assert(
  POD_UID &&
    GENERATION &&
    ROLE &&
    !existsSync("/var/run/secrets/kubernetes.io/serviceaccount/token"),
);
const session = new Session("/work", POD_UID, GENERATION, ROLE, "/cache");
const timeout = setTimeout(() => process.exit(2), 120000);
const server = createServer(async (req, res) => {
  try {
    assert(req.method === "POST" && req.url === "/v1/run");
    const result = await session.run(await body(req));
    timeout.refresh();
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify(result));
  } catch {
    res.writeHead(409).end();
  }
});
process.on("SIGTERM", () => server.close(() => process.exit(0)));
server.requestTimeout = 10000;
// Delay the inbound listener as well. Egress is already denied by /isolate.
setTimeout(() => server.listen(8081, "0.0.0.0"), 5000);
