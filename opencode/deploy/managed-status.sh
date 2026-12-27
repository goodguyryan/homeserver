# Appended only after preflight.sh verifies the admin host, context and Argo target.
set -eu
k opencode get pods -l app=scripted-controller -o custom-columns=READY:.status.containerStatuses[0].ready,IMAGE:.status.containerStatuses[0].imageID
k opencode-workers get pods,resourcequota,networkpolicy
k opencode-workers get pods -o custom-columns=NAME:.metadata.name,UID:.metadata.uid,PHASE:.status.phase
k opencode get networkpolicy
k default get validatingadmissionpolicy/opencode-scripted-workers validatingadmissionpolicybinding/opencode-scripted-workers
k opencode exec deploy/scripted-controller -- node -e '
const { DatabaseSync } = require("node:sqlite")
const db = new DatabaseSync("/state/tasks.db", { readOnly: true })
for (const query of [
  "SELECT enabled FROM switch",
  "SELECT count(*) AS unfinished FROM jobs WHERE finished IS NULL",
  "SELECT count(*) AS openGrants FROM workers JOIN tasks USING(task) WHERE tasks.state = ?",
  "SELECT phase,count(*) AS leases FROM leases GROUP BY phase",
  "SELECT task,state,digest FROM tasks ORDER BY rowid DESC LIMIT 30",
  "SELECT task,role,uid,phase,gb FROM leases WHERE released IS NULL",
  "SELECT count(*) AS deliveries,count(received) AS receipts FROM deliveries",
  "SELECT sum(coalesce(settled,maximum)) AS simulatedFen,sum(CASE WHEN settled IS NULL THEN maximum ELSE 0 END) AS simulatedHeld FROM charges"
]) console.log(JSON.stringify(db.prepare(query).all(...(query.includes("?") ? ["open"] : []))))
if (db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get("liability")) {
  console.log(db.prepare("SELECT state,zone FROM inference_policy").get())
  console.log(db.prepare("SELECT id,run,period,actual,held,outcome FROM liability WHERE actual IS NULL").all())
  console.log(db.prepare("SELECT settled,sum(actual) AS settledFen FROM liability GROUP BY settled").all())
} else console.log("Managed liability table absent")
db.close()'
k opencode exec -i opencode-0 -- python3 - <<'PY'
import json, subprocess
def cli(*args):
    return subprocess.check_output(["opencode",*args,"--server","http://127.0.0.1:4096"],text=True,stderr=subprocess.DEVNULL)
version = subprocess.check_output(["opencode","--version"], text=True).strip().split()[-1]
assert version in ("2.6.1","v2.6.1")
links = json.loads(cli("auth","list","--format","json"))
for name, method in [("openai","oauth"),("deepseek","key")]:
    matches = [c for p in links if p["id"] == name for c in p["connections"]]
    print(name, "single expected connection", len(matches)==1 and matches[0].get("method")==method and not matches[0].get("status"))
models = cli("models").splitlines()
for m in ["openai/gpt-6.3-astra","openai/gpt-6.2-sol","deepseek/deepseek-flash"]:
    print(m, "listed", m in models)
PY
if test -n "$(k opencode get deployment managed-provider --ignore-not-found -o name)"; then
  k opencode get pods -l app=managed-provider -o custom-columns=NODE:.spec.nodeName,READY:.status.containerStatuses[*].ready,IMAGES:.status.containerStatuses[*].imageID,TOKEN:.spec.automountServiceAccountToken
  k opencode get pvc managed-account
  k opencode exec deployment/managed-provider -c sender -- node dist/provider-main.js probe low
  k opencode exec deployment/managed-provider -c sender -- node dist/provider-main.js audit
fi
printf 'Managed inventory complete. No inference or transport attestation.\n'
