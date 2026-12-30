"""Upgrade only the operator-managed workspace and keep its key and history."""
import base64
import hashlib
import json
import os
from pathlib import Path
import time
import urllib.parse
import urllib.request

os.umask(0o077)
root = Path.home() / "investigations"
state = Path.home() / ".native-investigations"
grant = state / "host.json"
cfg = json.loads(grant.read_text())
assert cfg["root"] == str(root) and cfg["state"] == str(state)
assert not state.is_symlink() and not root.is_symlink()
payload = base64.b64decode("BUNDLE")
version = hashlib.sha256(payload).hexdigest()[:16]
release = state / version
release.mkdir(exist_ok=True)
assert release.resolve() == release
bundle = json.loads(payload)
for name, source in bundle["modules"].items():
    dest = release / name
    assert dest.resolve() == dest
    if dest.exists():
        assert dest.read_text() == source
    else:
        dest.write_text(source)
plugin = root / ".opencode/plugins/workspace.js"
profile = root / ".opencode/opencode.json"
assert plugin.resolve() == plugin and profile.resolve() == profile
assert state.as_uri() in plugin.read_text() and "workspacePlugin" in plugin.read_text()
assert json.loads(profile.read_text())["default_agent"] == "coordinator"
loader = ('import {readFileSync} from "node:fs";\n'
          'import {workspacePlugin} from "' + (release / "workspace.mjs").as_uri() + '";\n'
          'export default workspacePlugin({...JSON.parse(readFileSync(' +
          json.dumps(str(grant)) + ', "utf8")),version:"' + version + '"});\n')
for target, contents in [(plugin, loader), (profile, json.dumps(bundle["profile"]))]:
    backup = release / (target.name + ".previous")
    assert backup.resolve() == backup
    if not backup.exists():
        backup.write_bytes(target.read_bytes())
    temp = release / (target.name + ".tmp")
    assert temp.resolve() == temp
    temp.write_text(contents)
    temp.replace(target)

auth = base64.b64encode(("opencode:" + os.environ["OPENCODE_PASSWORD"]).encode()).decode()


def api(route, data=None):
    req = urllib.request.Request("http://127.0.0.1:4096/api/" + route, data=data,
                                 headers={"Authorization": "Basic " + auth})
    return urllib.request.urlopen(req, timeout=25).read()


print("RELEASE", version, flush=True)
projects = [root / name for name in ("retry", "ms") if (state / (name + ".head")).exists()]
if not projects:
    print("Installed without demo roots. Check the ready event on first project open.", flush=True)
    raise SystemExit(0)
audit = state / "audit"
offset = audit.stat().st_size if audit.exists() else 0
api("location/reload", b"")
for i in range(30):
    for directory in projects:
        api("agent?" + urllib.parse.urlencode({"location[directory]": str(directory)}))
    events = [json.loads(line) for line in audit.read_bytes()[offset:].splitlines()] if audit.exists() else []
    if all(any(e.get("directory") == str(d) and e.get("version") == version and
               e["action"] == "ready" for e in events) for d in projects):
        print("FRESH SETUP OBSERVED", version, [str(d) for d in projects], flush=True)
        print("Verify enforcement separately before use.", flush=True)
        break
    time.sleep(0.6)
else:
    raise RuntimeError("No readiness receipt for this release. Do not prompt.")
