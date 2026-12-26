import { run } from "./provider.js";
// Keep SDK exceptions, provider inputs, credentials and task text out of logs.
run(process.argv[2], process.argv[3]).catch(() => {
  console.error(
    "Managed provider action unavailable. Check the sealed inventory and approval state.",
  );
  process.exit(1);
});
