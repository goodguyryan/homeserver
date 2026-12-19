import { home } from "./server.js";
import { localServer, exportCandidate } from "./entry.js";
import { fixture } from "./routing.js";
import { manage } from "./workflow.js";
import { provider } from "./script.js";
const request = process.argv.slice(2).join(" ") || "Set both ports to 8200";
const root = home();
const site = await localServer(root, provider());
try {
  const sample = fixture(site.managed.directory);
  const result = await manage(root, site, request);
  sample.check();
  if (result.state === "accepted") {
    const out = exportCandidate(root, result.digest);
    console.log(
      result.diff,
      result.digest,
      "\nDraft and diff in",
      out,
      "\nDisposable home",
      root,
    );
  } else console.log(result.state);
} finally {
  site.close();
}
