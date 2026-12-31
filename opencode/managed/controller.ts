import { Fleet } from "./fleet.js";
import { managedDesk } from "./relay.js";
import { Hosted, serve } from "./hosted.js";
import { Kubernetes } from "./kube.js";
import { setTimeout as wait } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { register } from "./profiles.js";
import { nativeServer } from "./investigation.js";
const image = process.env.WORKER_IMAGE!;
const fleet = new Fleet("/state/tasks.db", new Kubernetes(image), image);
const app = new Hosted("/state", fleet, managedDesk(fleet));
// Restart never revives a previous managed inference approval.
app.desk.spend.stop("paused");
// The image carries a real synthetic Git snapshot. Seed once and preserve
// its revision across image upgrades. Registration never creates a grant.
if (
  fleet.db.one("SELECT 1 FROM inference_policy WHERE state='paused'") &&
  !fleet.db.one("SELECT 1 FROM project_profiles WHERE repo='port-loader'")
)
  register(
    fleet.db,
    JSON.parse(
      readFileSync(new URL("../port-loader.json", import.meta.url), "utf8"),
    ),
  );
const investigations = nativeServer(fleet, app.desk.spend, false, "/cache");
await app.tick();
investigations.listen(8082, "0.0.0.0");
serve(app, process.env.OPENCODE_PASSWORD!, process.env.ORIGIN!).listen(
  8080,
  "0.0.0.0",
);
process.on("SIGTERM", () => process.exit(0));
for (;;) {
  await wait(750);
  await app.tick();
}
