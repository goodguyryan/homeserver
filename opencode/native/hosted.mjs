import { profile } from "./profile.mjs";
import { readFileSync, openSync, closeSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const [command, rev] = process.argv.slice(2);
if (
  !["prepare", "live", "preview", "status"].includes(command) ||
  !/^[a-f0-9]{40}$/.test(rev)
)
  throw Error(
    "Expected prepare, live, preview or status and a full human-merged SHA",
  );
const read = (name) =>
  readFileSync(new URL(name, import.meta.url), "utf8").replaceAll("\r", "");
const encode = (s) => Buffer.from(s).toString("base64");
const python = read("hosted.py")
  .replace("PROFILE_B64", encode(JSON.stringify(profile())))
  .replace("PROTOCOL_B64", encode(read("protocol.mjs")))
  .replace(
    "PLUGIN_B64",
    encode(read("plugin.mjs").replace('"./protocol.mjs"', '"../protocol.mjs"')),
  );
const pin = read("../deploy/render.mjs").match(
  /ghcr\.io\/goodguyryan\/homeserver-opencode@sha256:[a-f0-9]{64}/,
)[0];
const script = String.raw`set -euo pipefail
set +x
trap 'echo "Phase 4A stopped at line $LINENO. Check receipts before any more calls."' ERR
test "$(hostname -s)" = k8-cp1
k() { kubectl --context kubernetes-admin@kubernetes -n opencode "$@"; }
w() { kubectl --context kubernetes-admin@kubernetes -n opencode-workers "$@"; }
for i in {1..60}; do
  status=$(k -n argocd get application homeserver-k8s -o jsonpath='{.status.sync.revision} {.status.sync.status} {.status.health.status}')
  if [ "$status" = "${rev} Synced Healthy" ]; then break; fi
  sleep 5
done
echo "ARGO $status"
test "$status" = "${rev} Synced Healthy"
test "$(k get ns kube-system -o jsonpath='{.metadata.uid}')" = 34316ca8-adeb-4433-bf35-b95b7ae2a3e5
test "$(k get pods -l app=managed-provider -o jsonpath='{.items[*].status.containerStatuses[?(@.name=="sender")].imageID}')" = "${pin}"
test "$(k get pods -l app=scripted-controller -o jsonpath='{.items[*].status.containerStatuses[*].imageID}')" = "${pin}"
test "$(k get deploy scripted-controller -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="WORKER_IMAGE")].value}')" = "${pin}"
test "$(w get networkpolicy private-workers -o jsonpath='{.spec.podSelector} {.spec.policyTypes[*]} {.spec.egress[*]}')" = '{} Ingress Egress '
test "$(w get validatingadmissionpolicy opencode-scripted-workers -o jsonpath='{.spec.failurePolicy}')" = Fail
test "$(w get validatingadmissionpolicybinding opencode-scripted-workers -o jsonpath='{.spec.validationActions[*]}')" = Deny
w get quota worker-pool
k exec deploy/managed-provider -c sender -- node dist/provider-main.js probe medium | python3 -c '
import sys,json
s=json.load(sys.stdin)
print("ROUTES",s["policy"],s["inFlight"],bool(s["flash"]))
assert s["flash"] and s["inFlight"]==0 and s["policy"] in ("paused","owner")'
report() {
 k exec -i deploy/scripted-controller -- node --input-type=module - <<'NODE'
import {Store} from "./dist/control.js";
const db=new Store("/state/tasks.db");
for(const plan of db.all("SELECT task,primary_model,project,state FROM native_plan JOIN tasks USING(task) ORDER BY native_plan.rowid DESC LIMIT 4")){
 console.log("RUN",JSON.stringify(plan));
 console.log("LEASES",JSON.stringify(db.all("SELECT uid,session,node,gb,phase,released,terminal FROM leases WHERE task=?",plan.task)));
 console.log("EVIDENCE",JSON.stringify(db.all("SELECT key,result FROM turns WHERE task=? AND key LIKE '%/3'",plan.task)));
 console.log("FLASH",JSON.stringify(db.all("SELECT outcome,usage IS NOT NULL as observed FROM liability WHERE run=?",plan.task)));
}
console.log("ALLOCATED",db.one("SELECT coalesce(sum(gb),0) gb FROM leases WHERE phase NOT IN ('queued','released')").gb);
NODE
 w get pods -o custom-columns='POD:.metadata.name,UID:.metadata.uid'
 w get quota worker-pool
}
if [ "${command}" = status ]; then report; exit; fi
trap report EXIT
test "$(w get quota worker-pool -o jsonpath='{.status.hard.requests\.memory} {.status.hard.limits\.memory} {.status.used.requests\.memory} {.status.used.limits\.memory}')" = '20G 20G 0 0'
k exec deploy/scripted-controller -- node --input-type=module -e '
 import {Store} from "./dist/control.js";
 import {provision} from "./dist/investigation.js";
 const db=new Store("/state/tasks.db");
 if(db.one("SELECT 1 FROM leases WHERE released IS NULL")||db.one("SELECT 1 FROM development WHERE state IN (\x27running\x27,\x27queued\x27)"))process.exit(1);
 const grant=provision(db);
 const {expires}=db.one("SELECT expires FROM native_sample WHERE id=?",grant.project);
 console.log(JSON.stringify({...grant,expires}));
' | k exec -i opencode-0 -- python3 -u -c 'import base64;exec(base64.b64decode("${encode(python)}"))' ${command}
`;
if (command === "preview") process.stdout.write(script);
else {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw Error("Use a private interactive terminal");
  const out = fileURLToPath(new URL("../.private/", import.meta.url));
  mkdirSync(out, { recursive: true });
  const path = join(
    out,
    "4a-" +
      command +
      "-" +
      rev.slice(0, 12) +
      (command === "live" ? "" : "-" + Date.now()) +
      ".log",
  );
  const fd = openSync(path, "wx");
  console.log(
    "Phase 4A",
    command,
    "on user@k8-cp1. Enter your SSH password if requested. Log",
    path,
  );
  const result = spawnSync(
    "ssh.exe",
    [
      "-T",
      "-o",
      "StrictHostKeyChecking=yes",
      "-o",
      "ForwardAgent=no",
      "-o",
      "IdentitiesOnly=yes",
      "-o",
      "ConnectTimeout=10",
      "-i",
      join(homedir(), ".ssh", "mykey"),
      "user@k8-cp1",
      "tr -d '\\r' | bash -s",
    ],
    { input: script, stdio: ["pipe", fd, "inherit"] },
  );
  closeSync(fd);
  const record = readFileSync(path, "utf8");
  for (const line of record.split(/\r?\n/)) {
    if (
      /^(PROJECT |SESSION |CHECK |INCOMPLETE |REUSED GRANT |ALLOCATED )/.test(
        line,
      )
    )
      console.log(line);
  }
  console.log("SSH exit", result.status, "Review evidence before another run.");
  process.exitCode = result.status ?? 1;
  if (
    command === "live" &&
    (!record.includes("REUSED GRANT BLOCKED ") ||
      /^(?:BLOCK CHECK INCOMPLETE|INCOMPLETE) /m.test(record))
  )
    process.exitCode = 1;
}
