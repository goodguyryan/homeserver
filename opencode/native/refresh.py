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
