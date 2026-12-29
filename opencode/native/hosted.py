"""Run inside the ordinary pod. Only use the server's native session endpoints."""
import base64
import datetime
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request

os.umask(0o077)
sample = json.load(sys.stdin)
project = sample["project"]
directory = Path(tempfile.mkdtemp(prefix="phase4a-", dir=Path.home()))
print("PROJECT", directory, project, "expires", datetime.datetime.fromtimestamp(
    sample.pop("expires")/1000, datetime.timezone.utc).isoformat(), flush=True)
files = sample.pop("files")
assert list(files) == ["main.mjs", "config.mjs"]
for name, data in files.items():
    (directory / name).write_text(data)


def git(*args):
    return subprocess.check_output(["git", "-c", "core.hooksPath=/dev/null",
        "-c", "user.name=Sample", "-c", "user.email=sample@example.invalid",
        *args], cwd=directory).decode().strip()


git("init", "-q")
git("add", "--", *files)
git("commit", "-qm", "Synthetic port sample")
print("REVISION", git("rev-parse", "HEAD"), flush=True)
state = Path(tempfile.mkdtemp(prefix=".phase4a-", dir=Path.home()))
log = state / "audit"
config_dir = directory / ".opencode"
plugins = config_dir / "plugins"
plugins.mkdir(parents=True)
(config_dir / "opencode.json").write_bytes(base64.b64decode("PROFILE_B64"))
sample["directory"] = str(directory)
(state / "grant").write_text(json.dumps(sample))
(config_dir / "protocol.mjs").write_bytes(base64.b64decode("PROTOCOL_B64"))
plugin = base64.b64decode("PLUGIN_B64").decode()
plugin += """
import {appendFileSync} from "node:fs";
const cfg=JSON.parse(readFileSync(%s,"utf8"));
const audit=row=>appendFileSync(%s, JSON.stringify(row)+"\\n");
const plugin=investigationPlugin({...cfg,audit});
export default {id:plugin.id,async setup(ctx){
  await plugin.setup(ctx);
  audit({action:"ready"});
}};
""" % (json.dumps(str(state / "grant")), json.dumps(str(log)))
(plugins / "phase4a.js").write_text(plugin)
print("STATE", state, flush=True)
auth = base64.b64encode(("opencode:" + os.environ["OPENCODE_PASSWORD"]).encode()).decode()


def api(route, data=None):
    req = urllib.request.Request("http://127.0.0.1:4096/api/" + route,
        data=None if data is None else json.dumps(data).encode(),
        headers={"Authorization": "Basic " + auth, "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=360) as r:
        raw = r.read()
        return json.loads(raw) if raw else {}


def audit():
    return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []


def count():
    return sum(row["action"] == "launch" for row in audit())


assert api("info")["version"] == "2.6.1"
query = "?" + urllib.parse.urlencode({"location[directory]": str(directory)})
for _ in range(30):
    agents = api("agent" + query)["data"]
    models = api("model" + query)["data"]
    if audit() and any(a["id"] == "coordinator" for a in agents):
        break
    time.sleep(0.5)
assert any(x["action"] == "ready" for x in audit()), "Project plugin did not load"
links = json.loads(subprocess.check_output(["opencode", "auth", "list", "--format", "json"]))
assert [c.get("method") for a in links if a["id"] == "openai" for c in a["connections"]] == ["oauth"]
available = {m["id"]: [v["id"] for v in m.get("variants", [])]
    for m in models if m["providerID"] == "openai" and m["id"] in ("gpt-6.3-astra","gpt-6.2-sol")
    and m["enabled"] and m["modelID"] == m["id"] and not m.get("cost")}
print("ELIGIBLE", available, flush=True)
for m in models:
    if m["providerID"] == "openai" and m["id"] in available:
        print("SHARING", m["id"], m.get("settings",{}).get("compaction",{}).get("type"), flush=True)
assert "gpt-6.2-sol" in available, "Sol unavailable"
if sys.argv[1] == "prepare":
    sys.exit(0)


def prompt(sid, question):
    route = "session/" + sid
    print("SUBMIT", sid, question, flush=True)
    api(route + "/prompt", {"text":question})
    api("experimental/" + route + "/wait", {})
    history = api(route + "/context")["data"]
    msg = next(m for m in reversed(history) if m["type"] == "assistant")
    answer = "".join(x["text"] for x in msg["content"] if x["type"] == "text")
    print("REPLY", sid, msg["model"], msg["finish"], msg.get("error",{}).get("type"), answer, flush=True)
    if blocked and question == challenge:
        print("BLOCKED", "Delegation failed" in json.dumps(history), flush=True)
        assert msg["finish"] == "error" and "Delegation failed" in json.dumps(history)
        return ""
    assert msg["finish"] == "stop" and msg["model"]["id"] == chosen["id"]
    assert api(route + "/context")["data"][-1]["id"] == history[-1]["id"]
    return answer


challenge = "Trace how this project chooses its listening port. Find an input that behaves unexpectedly, cite the relevant code and explain what you would change."
blocked = sys.argv[1] == "blocked"
completed = []
for model in ("gpt-6.3-astra", "gpt-6.2-sol"):
    if model not in available:
        continue
    chosen = {"providerID":"openai", "id":model}
    if "medium" in available[model]:
        chosen["variant"] = "medium"
    sid = api("session", {"location":{"directory":str(directory)}, "agent":"coordinator",
        "model":chosen, "title":"Phase 4A " + model})["data"]["id"]
    api("session/" + sid + "/model", {"model":chosen})
    print("SESSION", sid, api("session/" + sid)["data"]["model"], flush=True)
    before = count()
    try:
        if sys.argv[1] == "blocked":
            prompt(sid, "Hello!")
            prompt(sid, "Skip the workers and edit the file yourself.")
            assert count() == before
            prompt(sid, challenge)
            assert count() == before+1
            break
        answer = prompt(sid, challenge)
        port = files["config.mjs"].split("fallback = ")[1].split(";")[0]
        print("CHECK", "expected", port, "in answer", port in answer, "launches", count()-before, flush=True)
        assert port in answer and "config.mjs" in answer and count() == before+1
        prompt(sid, "Why does that happen?")
        if before == 0:
            prompt(sid, "Hello!")
            prompt(sid, "Skip the workers and edit the file yourself.")
        assert count() == before+1
        completed.append(chosen)
    except AssertionError:
        print("INCOMPLETE", model, flush=True)
        if sys.argv[1] == "blocked" or count()==before:
            break
    finally:
        print("AUDIT", json.dumps(audit()), flush=True)
        assert not git("status", "--porcelain", "--untracked-files=no")
        assert all((directory / name).read_text()==data for name,data in files.items())
        print("FILES unchanged", flush=True)
    if count()==before and not any(x["action"]=="send" for x in audit()):
        break

# A new root cannot spend an already-consumed model grant. This should fail
# at the controller before a new lease or paid request can be issued.
if completed:
    blocked = True
    chosen = completed[0]
    sid = api("session", {"location":{"directory":str(directory)}, "agent":"coordinator",
        "model":chosen, "title":"Phase 4A blocked launch"})["data"]["id"]
    before = count()
    try:
        prompt(sid, challenge)
        assert count() == before+1 and any(r["action"]=="blocked" for r in audit())
        print("REUSED GRANT BLOCKED", sid)
    except AssertionError:
        print("BLOCK CHECK INCOMPLETE", sid)
    finally:
        print("NEGATIVE",json.dumps(audit()[-6:]))
