# OpenCode agents

Deploy [opencode.yml](../k8s/apps/opencode.yml) through the existing GitOps
workflow. Argo CD watches `main`. The first sync changes the pod template and
can roll the pod. The only new resource is the `opencode-agents` ConfigMap.

## Using the agents

Open **one project folder under `/home/opencode/delegated/`** on the existing
server. Start a fresh session with **astra** and **openai/gpt-6.3-astra**.
Keep your preferred reasoning setting. Selecting an agent alone does not
switch the current session model. Use `/home/opencode/workspace` as usual
for normal sessions.

- **Astra** coordinates independent investigations and owns the final decision.
- **Flash** searches and reads the project. **Sol** synthesizes supplied
  evidence on ChatGPT. Neither worker can delegate. Pro is disabled.
- Only use self-contained, non-sensitive projects approved for DeepSeek.
  Open the individual folder, never the parent containing other projects.
  Keep personal instructions, secrets, symlinks and extra OpenCode configs
  out of these projects. The project disables the built-in instruction
  loader. Search can still expose file contents. This is no OS sandbox.

The pod links a **new** `$HOME/delegated/.opencode` to the read-only
`/opt/opencode-agents` mount. It never adopts a pre-existing directory.
If that path was already in use, stop and resolve the collision before use.
The normal configuration, provider connections and Phase 0.5 files stay put.

## Optional routing check after rollout

Use PowerShell on the homelab admin machine. Run the next block once. It
creates a private temporary folder with two harmless files on the server.

```powershell
$ctx = Read-Host 'Verified homelab context'
if ([string]::IsNullOrWhiteSpace($ctx)) { throw 'Missing context' }
kubectl --context $ctx -n opencode rollout status statefulset/opencode --timeout=5m
if ($LASTEXITCODE) { throw 'Check rollout' }
$fixture = @'
import pathlib, tempfile
root = pathlib.Path('/home/opencode/delegated')
assert not root.is_symlink() and (root/'.opencode').resolve() == pathlib.Path('/opt/opencode-agents')
work = pathlib.Path(tempfile.mkdtemp(dir=root, prefix='check-'))
(work/'README.md').write_text('# Sample\n\nThe service listens on port 8142.\n')
(work/'config.json').write_text('{\n  "port": 9073\n}\n')
print(work)
'@ | kubectl --context $ctx -n opencode exec -i opencode-0 -- python3 -
if ($LASTEXITCODE -or !$fixture) { throw 'Check the opt-in directory' }
$fixture
```

1. Run the **verification block** below in the same terminal. Stop if it fails.
   If OpenAI is missing, use `/connect` → **OpenAI** → **Sign in with ChatGPT**
   on the server and complete browser authorization. Never add an OpenAI
   key. Leave the existing DeepSeek connection alone.
2. Open the exact folder printed above in OpenCode. Only after separate
   spending approval and a verified provider-side bound, send this once.
   Native requests can retry. Stop if isolation or spend is uncertain.

> Use DeepSeek flash for two independent investigations in this folder.
> Assign only README.md to one session and only config.json to the other.
> Each must cite the port, file, line and short quote. After both return,
> give both results to sol once for consolidation. Make the final comparison
> yourself. No edits, other workers, model overrides or retries.

3. Repeat the verification block. Expect unchanged hashes, one Astra root
   and three successful direct children. Verify each assistant model, two
   independent reads and three returned findings. Check Sol receives and
   preserves README.md line 3 (8142) and config.json line 2 (9073), and
   Astra identifies the disagreement. Fail on extra sessions or forbidden calls.
4. Close the trial and delete only the two generated files and their
   printed `check-…` folder. Keep the parent directory and its config link.

### Verification block

This uses the existing pod CLI and reads only the fixture's session tree.
Keep the evidence local.

```powershell
kubectl --context $ctx -n opencode get pod opencode-0 -o jsonpath='{.metadata.uid}'
@'
import hashlib, json, os, pathlib, sqlite3, subprocess, sys
P = pathlib.Path
work = P(sys.argv[1]).resolve()
assert work.parent == P('/home/opencode/delegated') and work.name.startswith('check-')
os.chdir(work)
def cli(*args):
    return subprocess.check_output(['opencode', *args, '--server', 'http://127.0.0.1:4096'], text=True)
assert subprocess.check_output(['opencode','--version'], text=True).strip().split()[-1] in ('2.6.1','v2.6.1')
assert sorted(p.name for p in work.iterdir()) == ['README.md','config.json']
config = work.parent / '.opencode' / 'opencode.json'
for f in (config, work/'README.md', work/'config.json'):
    print(f.name, hashlib.sha256(f.read_bytes()).hexdigest())
cfg = json.loads(config.read_text())
sources = json.loads(cli('debug','config'))
assert [p for s in sources for p in s.get('info',{}).get('plugins',[])] == ['-opencode.config.instruction'], 'Check instruction isolation'
agents = {a['id']:a for a in json.loads(cli('debug','agents'))}
assert set(agents) == {'astra','sol','flash','title','summary','compaction'}, 'Unexpected agents'
models = cli('models').splitlines()
assert 'deepseek/deepseek-v4-pro' not in models
for name in ('astra','sol','flash'):
    a, expected = agents[name], cfg['agents'][name]
    model = a['model']['providerID'] + '/' + a['model']['id']
    assert model == expected['model'] and model in models and a['mode'] == expected['mode'], name
    rules = a['permissions']
    deny = cfg['permissions'][0]
    tail = rules[len(rules)-rules[::-1].index(deny):]
    required = expected['permissions'][1:]
    assert tail[:len(required)] == required, name
    assert all(r['effect'] == 'deny' for r in tail[len(required):]), name
    print(name, model)
auth = json.loads(cli('auth','list','--format','json'))
for name, method in [('openai','oauth'),('deepseek','key')]:
    links = [c for a in auth if a['id']==name for c in a['connections']]
    assert len(links)==1 and links[0].get('method')==method, 'Check '+name+' connection'
print('Preflight passed. Compare these hashes before and after the run.')
path = P(subprocess.check_output(['opencode','debug','paths','db'], text=True).strip())
db = sqlite3.connect(path.as_uri()+'?mode=ro', uri=True)
root = db.execute("SELECT id FROM session_v2 WHERE directory=? AND parent_id IS NULL AND agent='astra' ORDER BY time_created DESC LIMIT 1", (work.as_posix(),)).fetchone()
if not root:
    print('No Astra session yet')
    raise SystemExit
for row in db.execute("WITH RECURSIVE tree(id) AS (SELECT ? UNION SELECT s.id FROM session_v2 s JOIN tree t ON s.parent_id=t.id WHERE s.directory=?) SELECT id,parent_id,agent,idle_outcome FROM session_v2 JOIN tree USING(id)", (root[0],work.as_posix())):
    print(*row)
    for kind, data in db.execute("SELECT type,data FROM session_message WHERE session_id=? AND type IN ('assistant','synthetic') ORDER BY seq", (row[0],)):
        msg = json.loads(data)
        if kind == 'assistant':
            print(msg['agent'], msg['model'])
        elif msg.get('metadata',{}).get('source') == 'subagent':
            print('Received from', msg['metadata']['childID'], msg['text'])
    for data, in db.execute("SELECT data FROM session_part WHERE session_id=? AND type='tool'", (row[0],)):
        tool = json.loads(data)
        print(tool['name'], tool['state']['status'], tool['state']['input'])
'@ | kubectl --context $ctx -n opencode exec -i opencode-0 -- python3 - $fixture
if ($LASTEXITCODE) { throw 'Stop and review the failed check' }
```

## Persistence and rollback

Record the pod UID and config hash before an approved restart. Afterwards,
verify a new UID, identical config hash, the same provider methods and
unchanged guidance in normal sessions. Use a fresh disposable folder if
needed. No inference is required.

To roll back, revert the manifest change through GitOps. Remove only the
generated `.opencode` link if it still points to `/opt/opencode-agents`.
Retain all projects, the PVC and Secrets. Reverting can roll the pod.

[Model overrides](https://github.com/anomalyco/opencode/blob/v2.6.1/packages/core/src/tool/plugin/subagent.ts),
mandatory review, retry accounting and shared budget enforcement remain
Phase 2 work.
