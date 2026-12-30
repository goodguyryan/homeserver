"""Run only after a reviewed rollout and a drained workspace refresh."""
import base64
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile

os.umask(0o077)
payload = base64.b64decode("BUNDLE")
version = hashlib.sha256(payload).hexdigest()[:16]
bundle = json.loads(payload)
state = Path.home() / ".native-investigations"
release = state / version
config = Path.home() / "investigations/.opencode"
loader = config / "plugins/workspace.js"
assert loader.resolve() == loader and release.resolve() == release
profile = config / "opencode.json"
assert profile.resolve() == profile and json.loads(profile.read_text()) == bundle["profile"]
expected = ('import {readFileSync} from "node:fs";\n'
            'import {workspacePlugin} from "' + (release / "workspace.mjs").as_uri() + '";\n'
            'export default workspacePlugin({...JSON.parse(readFileSync(' +
            json.dumps(str(state / "host.json")) + ', "utf8")),version:"' + version + '"});\n')
assert loader.read_text() == expected
for name, contents in bundle["modules"].items():
    path = release / name
    assert path.resolve() == path and path.read_bytes() == contents.encode()
print("MATCHED PVC RELEASE", version, flush=True)

# Import only the installed runtime and compiled code of the verified controller.
# Never copy its /state, the live workspace key, login, history or provider data.
with tempfile.TemporaryDirectory(dir="/tmp", prefix="guard-") as temp:
    root = Path(temp)
    managed = root / "opencode/managed"
    managed.mkdir(parents=True)
    with tarfile.open(fileobj=sys.stdin.buffer, mode="r|") as archive:
        for member in archive:
            if member.issym() or member.islnk():
                continue
            assert member.name.split("/")[0] in ("dist", "node_modules", "package.json")
            assert member.isfile() or member.isdir()
            archive.extract(member, managed, filter="data")
    assert (managed / "dist/snapshot.js").read_text() == bundle["modules"]["snapshot.mjs"]
    for name, contents in json.loads(base64.b64decode("SCRIPTS")).items():
        file = root / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(contents)
    for name in bundle["modules"]:
        (root / "opencode/native" / name).write_bytes((release / name).read_bytes())
    env = dict(PATH="/usr/local/bin:/usr/bin:/bin", HOME=temp, TMPDIR=temp,
               OPENCODE_TEST_BINARY="/usr/local/bin/opencode", GIT_CONFIG_NOSYSTEM="1",
               GIT_CONFIG_GLOBAL="/dev/null", GIT_TERMINAL_PROMPT="0")
    subprocess.run(["node", "--test", "--test-concurrency=1", "../guard/probe.mjs",
                    "../native/workspace.test.mjs"], env=env, cwd=managed, check=True,
                   timeout=360, stdin=subprocess.DEVNULL)
print("DEPLOYED BINARY AND PVC LOOPBACK CHECK PASSED", version, flush=True)
