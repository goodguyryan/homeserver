"""One-time operator installation in the OpenCode home PVC. No model calls."""
import base64
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import time
import urllib.parse
import urllib.request

os.umask(0o077)
root = Path.home() / "investigations"
state = Path.home() / ".native-investigations"
bundle = json.loads(base64.b64decode("BUNDLE"))
grant = json.load(sys.stdin)
state.mkdir()
(root / ".opencode/plugins").mkdir(parents=True)
grant.update(root=str(root), state=str(state))
(state / "host.json").write_text(json.dumps(grant))
for name, source in bundle["modules"].items():
    (state / name).write_text(source)
(root / ".opencode/opencode.json").write_text(json.dumps(bundle["profile"]))
(root / ".opencode/plugins/workspace.js").write_text(
    'import { readFileSync } from "node:fs";\n'
    'import { workspacePlugin } from "' + (state / "workspace.mjs").as_uri() + '";\n'
    'export default workspacePlugin(JSON.parse(readFileSync(' +
    json.dumps(str(state / "host.json")) + ', "utf8")));\n')
print("WORKSPACE", root, grant["workspace"], flush=True)

# Optional disposable copies of real MIT-licensed packages with their notices.
# Only numeric defaults change. Never run code from an imported repository.
for name, files in bundle["projects"].items():
    directory = root / name
    directory.mkdir()
    for path, text in files.items():
        dest = directory / path
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(text)
    if name == "retry":
        target = directory / "lib/retry.js"
        old = "minTimeout: 1 * 1000,"
        new = "minTimeout: " + str(1100 + secrets.randbelow(7000)) + ","
    else:
        target = directory / "index.js"
        old = "str.length > 100"
        new = "str.length > " + str(120 + secrets.randbelow(500))
    assert target.read_text().count(old) == 1
    target.write_text(target.read_text().replace(old, new))

    def git(*args):
        return subprocess.check_output(["git", "-c", "core.autocrlf=false", "-c", "core.hooksPath=/dev/null",
            "-c", "user.name=Investigation", "-c", "user.email=test@example.invalid",
            *args], cwd=directory).decode().strip()

    git("init", "-q")
    git("add", ".")
    git("commit", "-qm", "Import public package with local settings")
    print("PROJECT", directory, git("rev-parse", "HEAD"), new, flush=True)
    (state / (name + ".head")).write_text(git("rev-parse", "HEAD"))

    def api(route):
        query = urllib.parse.urlencode({"location[directory]": str(directory)})
        auth = base64.b64encode(("opencode:" + os.environ["OPENCODE_PASSWORD"]).encode()).decode()
        req = urllib.request.Request("http://127.0.0.1:4096/api/" + route + "?" + query,
                                     headers={"Authorization": "Basic " + auth})
        return json.load(urllib.request.urlopen(req, timeout=10))["data"]

    for _ in range(25):
        agents = api("agent")
        api("model")
        audit = state / "audit"
        events = [json.loads(line) for line in audit.read_text().splitlines()] if audit.exists() else []
        if any(e.get("directory") == str(directory) and e["action"] == "ready" for e in events) and any(
                a["id"] == "coordinator" for a in agents):
            break
        time.sleep(0.5)
    else:
        raise RuntimeError("Plugin not ready. Do not submit a prompt.")
    models = [m["id"] for m in api("model") if m["providerID"] == "openai" and
              m["enabled"] and m["modelID"] == m["id"] and not m.get("cost")
              and m.get("settings", {}).get("compaction", {}).get("type") == "summary"]
    assert "gpt-6.2-sol" in models
    print("READY", name, models, flush=True)
