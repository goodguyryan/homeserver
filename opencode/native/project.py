"""Prepare the one public sample after verifying the workspace release."""
import time
import urllib.parse
import urllib.request

root = Path.home() / "investigations"
repo = root / "import-audit"
marker = state / "import-audit.head"
assert repo.resolve() == repo and marker.resolve() == marker
files = json.load(sys.stdin)
assert set(files) == {"package.json", "package-lock.json", "tsconfig.json",
                      "src/index.ts", "src/legacy.ts", "src/parse.ts",
                      "test/imports.test.mjs", "fixtures/imports.txt"}


def git(*args):
    return subprocess.check_output(
        ["git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false",
         "-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", *args],
        cwd=repo, env=dict(PATH="/usr/local/bin:/usr/bin:/bin", GIT_CONFIG_NOSYSTEM="1",
                           GIT_CONFIG_GLOBAL="/dev/null", GIT_TERMINAL_PROMPT="0"))


if not marker.exists():
    repo.mkdir()
    git("init", "-q", "-b", "main")
    for name, text in files.items():
        path = repo / name
        path.parent.mkdir(exist_ok=True)
        with path.open("xb") as dest:
            dest.write(text.encode())
    git("add", "--", *files)
    git("commit", "-qm", "Reproduce type-only import miscount")
    with marker.open("x") as dest:
        dest.write(git("rev-parse", "HEAD").decode().strip())
assert (repo / ".git").is_dir() and not (repo / ".git").is_symlink()
assert git("rev-parse", "HEAD").decode().strip() == marker.read_text()
assert sorted(git("ls-tree", "-r", "--name-only", "HEAD").decode().splitlines()) == sorted(files)
for name, text in files.items():
    assert git("cat-file", "blob", "HEAD:" + name) == text.encode()
print("VERIFIED SAMPLE BASE", marker.read_text(), flush=True)
