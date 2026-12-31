// Print a reviewable script for the existing private admin SSH connection.
// No secrets are generated here. Workspace credentials stay in the cluster.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { workspaceProfile } from "./profile.mjs";

const [
  mode,
  rev,
  packages = join(dirname(process.execPath), "node_modules/npm/node_modules"),
] = process.argv.slice(2);
assert(
  [
    "install",
    "refresh",
    "demo",
    "watch",
    "revise",
    "status",
    "guard",
    "drain",
    "project",
    "disable",
  ].includes(mode) && /^[a-f0-9]{40}$/.test(rev),
);
const read = (name) =>
  readFileSync(new URL(name, import.meta.url), "utf8").replaceAll("\r", "");
const encode = (s) => Buffer.from(s).toString("base64");
// Reuse the cluster identity, Argo, image, route, quota and policy preflight.
let preflight = execFileSync(
  process.execPath,
  [fileURLToPath(new URL("./hosted.mjs", import.meta.url)), "preview", rev],
  { encoding: "utf8" },
)
  .split("report() {")[0]
  .replace("Phase 4A", "Phase 4C");
const manifest = (name) =>
  mode === "drain"
    ? execFileSync("git", ["show", rev + ":k8s/apps/" + name], {
        encoding: "utf8",
      })
    : read("../../k8s/apps/" + name);
if (mode === "drain") {
  const managed = manifest("opencode-managed.yml").match(
    /ghcr\.io\/goodguyryan\/homeserver-opencode@sha256:[a-f0-9]{64}/g,
  );
  assert(managed?.length === 5 && new Set(managed).size === 1);
  preflight = preflight.replaceAll(
    /ghcr\.io\/goodguyryan\/homeserver-opencode@sha256:[a-f0-9]{64}/g,
    managed[0],
  );
}
const rollout = ["guard", "drain", "refresh", "project", "disable"].includes(
  mode,
);
if (rollout || mode === "status") {
  assert(preflight.includes('s["policy"] in ("paused","owner")'));
  preflight = preflight.replace(
    's["policy"] in ("paused","owner")',
    mode === "status"
      ? 's["policy"] in ("paused","owner","suspended","disabled")'
      : mode === "drain"
        ? 's["policy"] in ("paused","suspended")'
        : 's["policy"] == "suspended"',
  );
}
console.log(preflight);
const server = manifest("opencode.yml").match(
  /image: (ghcr\.io\/goodguyryan\/homeserver-opencode):sha-[a-f0-9]{12}@(sha256:[a-f0-9]{64})/,
);
assert(server);
console.log(`test "$(k get pod opencode-0 -o jsonpath='{.status.containerStatuses[?(@.name=="opencode")].imageID}')" = "${server[1]}@${server[2]}"
echo "SERVER ${server[2]}"`);
if (rollout) {
  console.log(`workers=$(w get pods -o name)
test -z "$workers"
test "$(w get quota worker-pool -o jsonpath='{.status.hard.requests\\.memory} {.status.hard.limits\\.memory} {.status.used.requests\\.memory} {.status.used.limits\\.memory}')" = '20G 20G 0 0'
for claim in opencode-data scripted-state managed-account; do
  test "$(k get pvc "$claim" -o jsonpath='{.status.phase}')" = Bound
  k get pvc "$claim" -o custom-columns='PVC:.metadata.name,UID:.metadata.uid,PHASE:.status.phase'
done
k exec -i deploy/scripted-controller -- node --input-type=module - <<'NODE'
${read("drain.mjs")}
check(${mode === "drain"});
NODE`);
}
console.log(`state=/home/opencode/.native-investigations
report() {
 k exec -i deploy/scripted-controller -- node --input-type=module - <<'NODE'
import {Store} from "./dist/control.js";
const db=new Store("/state/tasks.db");
for(const row of db.all("SELECT n.task,n.project,n.primary_model,n.session,n.message,t.base,t.state,json_extract(n.plan,'$.tree.revision') revision FROM native_turn n JOIN tasks t USING(task) WHERE n.project IN ('retry','ms','import-audit') ORDER BY n.rowid DESC LIMIT 5")){
 console.log("RUN",JSON.stringify(row));
 console.log("LEASES",JSON.stringify(db.all("SELECT uid,session,node,gb,phase,released,terminal FROM leases WHERE task=?",row.task)));
 console.log("FLASH",JSON.stringify(db.all("SELECT outcome,usage IS NOT NULL as observed FROM liability WHERE run=?",row.task)));
 console.log("EVIDENCE",JSON.stringify(db.all("SELECT key,result FROM turns WHERE task=? AND key LIKE '%/3'",row.task)));
}
console.log("ALLOCATED",db.one("SELECT coalesce(sum(gb),0) gb FROM leases WHERE phase NOT IN ('queued','released')").gb);
if(db.one("SELECT 1 FROM sqlite_master WHERE name='change_ticket'")){
 console.log("ACCESS",db.all("SELECT project,revision,expires FROM native_change_access"));
 console.log("CHANGES",db.all("SELECT task,state,digest,attempt FROM change_ticket JOIN tasks USING(task) ORDER BY tasks.rowid DESC LIMIT 5"));
}
NODE
 w get pods -o custom-columns='POD:.metadata.name,UID:.metadata.uid'
 w get quota worker-pool
}`);
if (["demo", "install", "refresh", "guard", "project"].includes(mode)) {
  const projects = {};
  if (mode === "demo") {
    for (const [name, paths] of Object.entries({
      retry: [
        "index.js",
        "lib/retry.js",
        "lib/retry_operation.js",
        "example/dns.js",
        "example/stop.js",
        "License",
        "package.json",
      ],
      ms: ["index.js", "license.md", "package.json"],
    })) {
      projects[name] = Object.fromEntries(
        paths.map((p) => [p, readFileSync(join(packages, name, p), "utf8")]),
      );
      const pkg = JSON.parse(projects[name]["package.json"]);
      assert(
        pkg.name === name &&
          pkg.version === (name === "retry" ? "0.12.0" : "2.1.3"),
      );
    }
  }
  const modules = {
    "protocol.mjs": read("protocol.mjs"),
    "plugin.mjs": read("plugin.mjs"),
    "workspace.mjs": read("workspace.mjs")
      .replace("../managed/dist/snapshot.js", "./snapshot.mjs")
      .replaceAll("../managed/dist/buildTree.js", "./buildTree.mjs"),
    "snapshot.mjs": read("../managed/dist/snapshot.js"),
    "buildTree.mjs": read("../managed/dist/buildTree.js").replace(
      '"./snapshot.js"',
      '"./snapshot.mjs"',
    ),
  };
  const python = (
    mode === "guard" || mode === "project"
      ? read("verify_release.py") +
        "\n" +
        (mode === "guard"
          ? read("guard.py")
          : read("project.py") + "\n" + read("reload.py"))
      : mode === "refresh"
        ? read("refresh.py") + "\n" + read("reload.py")
        : read("install.py")
  ).replace(
    "BUNDLE",
    encode(JSON.stringify({ modules, projects, profile: workspaceProfile() })),
  );
  if (!rollout)
    console.log(`test "$(w get quota worker-pool -o jsonpath='{.status.hard.requests\\.memory} {.status.hard.limits\\.memory} {.status.used.requests\\.memory} {.status.used.limits\\.memory}')" = '20G 20G 0 0'
k exec deploy/scripted-controller -- node --input-type=module -e '
 import {Store} from "./dist/control.js";
 const db=new Store("/state/tasks.db");
 if(!db.one("SELECT 1 FROM switch WHERE enabled=1") || db.one("SELECT 1 FROM leases WHERE released IS NULL") || db.one("SELECT 1 FROM development WHERE state IN (\\x27running\\x27,\\x27queued\\x27)") || db.one("SELECT 1 FROM native_runs JOIN tasks USING(task) WHERE state=\\x27open\\x27") || db.one("SELECT 1 FROM provider_queue WHERE state IN (\\x27queued\\x27,\\x27sending\\x27)"))process.exit(1);
'`);
  if (mode === "project") {
    console.log(`k exec deploy/scripted-controller -- node --input-type=module -e 'import {sampleProject} from "./dist/importAudit.js";console.log(JSON.stringify(sampleProject("/cache")))' | k exec -i opencode-0 -- python3 -u -c 'import base64,gzip;exec(gzip.decompress(base64.b64decode("${encode(gzipSync(python))}")))'
revision=$(k exec opencode-0 -- git -C /home/opencode/investigations/import-audit rev-parse HEAD)`);
  } else if (mode === "guard") {
    const scripts = {
      "opencode/guard/probe.mjs": read("../guard/probe.mjs"),
      "opencode/native/workspace.test.mjs": read("workspace.test.mjs"),
      "opencode/native/profile.mjs": read("profile.mjs"),
      "k8s/apps/opencode.yml":
        "opencode.json: |" +
        read("../../k8s/apps/opencode.yml")
          .split("opencode.json: |")[1]
          .split("---")[0],
    };
    const check = python.replace("SCRIPTS", encode(JSON.stringify(scripts)));
    console.log(
      `k exec deploy/scripted-controller -- tar -C /app -cf - dist node_modules package.json | k exec -i opencode-0 -- python3 -u -c 'import base64,gzip;exec(gzip.decompress(base64.b64decode("${encode(gzipSync(check))}")))' `,
    );
  } else if (mode === "refresh")
    console.log(
      `k exec opencode-0 -- python3 -u -c 'import base64,gzip;exec(gzip.decompress(base64.b64decode("${encode(gzipSync(python))}")))'`,
    );
  else
    console.log(`k exec opencode-0 -- sh -ec 'test ! -e "$HOME/investigations" && test ! -e "$HOME/.native-investigations" && test "$(opencode --version)" = "opencode v2.6.1"'
k exec deploy/scripted-controller -- node --input-type=module -e '
 import {Store} from "./dist/control.js";
 import {enableWorkspace} from "./dist/investigation.js";
 const db=new Store("/state/tasks.db");
 if(!db.one("SELECT 1 FROM switch WHERE enabled=1") || db.one("SELECT 1 FROM leases WHERE released IS NULL") || db.one("SELECT 1 FROM development WHERE state IN (\\x27running\\x27,\\x27queued\\x27)"))process.exit(1);
 console.log(JSON.stringify(enableWorkspace(db)));
' | k exec -i opencode-0 -- python3 -u -c 'import base64,gzip;exec(gzip.decompress(base64.b64decode("${encode(gzipSync(python))}")))'`);
}
if (mode === "project" || mode === "disable") {
  console.log(`k exec -i deploy/scripted-controller -- node --input-type=module - "${mode === "project" ? "$revision" : ""}" <<'NODE'
${read("drain.mjs")}
const db=new DatabaseSync("/state/tasks.db");
const revision=process.argv[2];
const expiry=Date.now()+3600000;
drained(db,false,()=>{
  db.exec("DELETE FROM native_change_access WHERE project='import-audit'");
  ${
    mode === "project"
      ? `assert(/^[0-9a-f]{40}$/.test(revision));
  db.prepare("INSERT INTO native_change_access VALUES('import-audit',?,?)").run(revision,expiry);`
      : ""
  }
});
console.log("DEVELOPMENT",db.prepare("SELECT project,revision,expires FROM native_change_access").all());
db.close();
NODE`);
}
if (mode === "revise") {
  console.log(`k exec -i opencode-0 -- python3 - <<'PY'
from pathlib import Path
import re, secrets, subprocess
root=Path.home()/"investigations/retry"
def git(*args):
 return subprocess.check_output(["git","-c","core.hooksPath=/dev/null","-c","user.name=Investigation","-c","user.email=test@example.invalid",*args],cwd=root).decode().strip()
assert git("rev-parse","HEAD")== (Path.home()/".native-investigations/retry.head").read_text()
assert not git("status","--porcelain")
f=root/"lib/retry.js"
new="minTimeout: "+str(9000+secrets.randbelow(9000))+","
s,n=re.subn(r"minTimeout: [0-9]+,",new,f.read_text())
assert n==1
f.write_text(s)
git("commit","-qm","Adjust minimum delay","--","lib/retry.js")
print("REVISION",git("rev-parse","HEAD"),new)
PY`);
}
if (mode === "watch" || mode === "demo" || mode === "revise") {
  console.log(`last=0
for i in {1..120}; do
  events=$(k exec opencode-0 -- cat "$state/audit")
  n=$(printf '%s\\n' "$events" | wc -l)
  if [ "$n" -gt "$last" ]; then
    printf '%s\\n' "$events" | tail -n +"$((last+1))"
    last=$n
    report
  fi
  sleep 10
done`);
}
if (!rollout && mode !== "install") console.log("report");
