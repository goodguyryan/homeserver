auth = base64.b64encode(("opencode:" + os.environ["OPENCODE_PASSWORD"]).encode()).decode()


def api(route, data=None):
    req = urllib.request.Request("http://127.0.0.1:4096/api/" + route, data=data,
                                 headers={"Authorization": "Basic " + auth})
    return urllib.request.urlopen(req, timeout=25).read()


print("RELEASE", version, flush=True)
projects = [root / name for name in ("retry", "ms", "import-audit") if (state / (name + ".head")).exists()]
projects += [root / path.stem for path in sorted((state / "access").glob("*.json")) if root / path.stem not in projects]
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
