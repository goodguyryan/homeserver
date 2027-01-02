import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { randomUUID } from "node:crypto";

// Operator-side generator only. An existing project needs an explicit reviewed
// commit. A new isolated copy imports just the named committed subtrees.
export async function enrollment(mode, path, verify, reload, drain) {
  const config = JSON.parse(readFileSync(path, "utf8"));
  const { project, revision, recipe, source } = config;
  assert(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(project));
  const enable = mode === "enroll";
  const id = randomUUID();
  const encode = (value) => Buffer.from(value).toString("base64");
  let files;
  if (enable) {
    assert(
      config.scope === "eligible committed text and future revisions" &&
        /^[0-9a-f]{40}$/.test(revision),
    );
    assert(
      recipe &&
        recipe.checks?.tests &&
        ["locked", "none"].includes(recipe.dependencies),
    );
    if (source) {
      const git = (...args) =>
        execFileSync(
          "git",
          ["--no-replace-objects", "-C", source.repository, ...args],
          { maxBuffer: 16 * 1024 * 1024 },
        );
      assert(
        Array.isArray(source.paths) &&
          source.paths.length &&
          source.paths.every(
            (x) => /^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(x) && !x.includes(".."),
          ),
      );
      const rows = git("ls-tree", "-rz", revision, "--", ...source.paths)
        .toString()
        .split("\0")
        .filter(Boolean);
      assert(rows.length && rows.length <= 2048);
      files = Object.fromEntries(
        rows.map((row) => {
          const m = /^100644 blob ([0-9a-f]{40})\t(.+)$/.exec(row);
          assert(m && (!source.strip || m[2].startsWith(source.strip + "/")));
          const raw = git("cat-file", "blob", m[1]);
          assert(raw.equals(Buffer.from(raw.toString())));
          return [
            source.strip ? m[2].slice(source.strip.length + 1) : m[2],
            raw.toString(),
          ];
        }),
      );
      assert(Object.keys(files).length === rows.length);
      const { complete } = await import("../managed/dist/buildTree.js");
      const { recipeFor } = await import("../managed/dist/projectChecks.js");
      recipeFor(complete(revision, files), recipe);
    }
  }
  const python =
    verify +
    "\n" +
    `
import uuid, time, urllib.parse, urllib.request
root=Path.home()/"investigations"
project="${project}"
directory=root/project
access=state/"access"
record=access/(project+".json")
workspace=json.loads((state/"host.json").read_text())["workspace"]
assert str(uuid.UUID(workspace))==workspace
assert directory.resolve()==directory and record.resolve()==record and access.resolve()==access
os.umask(0o077)
access.mkdir(exist_ok=True)
if ${enable ? "True" : "False"}:
    assert not record.exists()
    def git(*args):
        return subprocess.check_output(["git","-c","core.hooksPath=/dev/null","-c","core.fsmonitor=false","-c","user.name=Approved source","-c","user.email=local@example.invalid",*args],cwd=directory,env=dict(PATH="/usr/local/bin:/usr/bin:/bin",GIT_CONFIG_NOSYSTEM="1",GIT_CONFIG_GLOBAL="/dev/null",GIT_TERMINAL_PROMPT="0")).decode().strip()
    if ${files ? "True" : "False"}:
        import gzip
        inputs=json.loads(gzip.decompress(base64.b64decode(sys.stdin.buffer.read())))
        directory.mkdir()
        git("init","-q","-b","main")
        for name,text in inputs.items():
            target=directory/name
            assert directory in target.resolve().parents
            target.parent.mkdir(exist_ok=True,parents=True)
            with target.open("xb") as out: out.write(text.encode())
        git("add","-f","--",*inputs)
        git("commit","-qm","Isolated source from ${enable ? revision : ""}")
        for name,text in inputs.items():
            assert subprocess.check_output(["git","cat-file","blob","HEAD:"+name],cwd=directory)==text.encode()
    else:
        assert git("rev-parse","HEAD")=="${enable ? revision : ""}"
    repo=directory/".git"
    assert repo.resolve()==repo and repo.is_dir() and git("rev-parse","--show-toplevel")==str(directory)
    stat=repo.stat()
    with record.open("x") as out:
        json.dump(dict(project=project,workspace=workspace,enrollment="${id}",identity=f"{stat.st_dev}:{stat.st_ino}"),out)
    print("BASE",git("rev-parse","HEAD"),flush=True)
else:
    if record.exists():
        assert json.loads(record.read_text())["workspace"]==workspace
        record.unlink()
print("WORKSPACE",workspace,flush=True)
` +
    "\n" +
    reload;
  const payload = files ? encode(gzipSync(JSON.stringify(files))) : "";
  console.log(`k exec -i opencode-0 -- python3 -u -c 'import base64,gzip;exec(gzip.decompress(base64.b64decode("${encode(gzipSync(python))}")))' <<'INPUT'
${payload}
INPUT
workspace=$(k exec opencode-0 -- python3 -c 'import json;print(json.load(open("/home/opencode/.native-investigations/host.json"))["workspace"])')
k exec -i deploy/scripted-controller -- node --input-type=module - "$workspace" <<'NODE'
${drain}
const db=new DatabaseSync("/state/tasks.db");
const workspace=process.argv[2],project="${project}";
drained(db,false,()=>{
  assert(db.prepare("SELECT 1 FROM native_workspace WHERE id=? AND enabled=1").get(workspace));
  ${enable ? `db.prepare("INSERT INTO native_enrollment VALUES(?,?,?,?)").run(workspace,project,"${id}",Buffer.from("${encode(JSON.stringify(recipe))}","base64").toString());` : `db.prepare("DELETE FROM native_enrollment WHERE workspace=? AND project=?").run(workspace,project);`}
});
console.log("ENROLLED",db.prepare("SELECT project FROM native_enrollment WHERE workspace=?").all(workspace));
db.close();
NODE`);
}
