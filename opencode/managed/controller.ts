import { Fleet } from "./fleet.js";
import { canaryDesk } from "./relay.js";
import { Hosted, serve } from "./hosted.js";
import { Kubernetes } from "./kube.js";
import { setTimeout as wait } from "node:timers/promises";
const image = process.env.WORKER_IMAGE!;
const fleet = new Fleet("/state/tasks.db", new Kubernetes(image), image);
const app = new Hosted("/state", fleet, canaryDesk(fleet));
// Restart never revives a previous managed inference approval.
app.desk.spend.stop("paused");
await app.tick();
serve(app, process.env.OPENCODE_PASSWORD!, process.env.ORIGIN!).listen(
  8080,
  "0.0.0.0",
);
process.on("SIGTERM", () => process.exit(0));
for (;;) {
  await wait(750);
  await app.tick();
}
