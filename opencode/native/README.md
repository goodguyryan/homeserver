# Phase 4A · Native OpenCode investigation

**The trusted sample passed in the hosted OpenCode 2.6.1 browser UI and through its chat API.** Both paths completed investigations with Astra and Sol as selected primaries. Native permissions alone let a model finish without calling an explorer. The loaded project plugin guards the response and disables all other model tools. See the [implementation handoff and browser results](HANDOFF.md) for evidence, limits and file ownership.

## Repeat in the app

The homelab operator prepares a fresh project once. Run from the repository root in a private PowerShell window with Node 22, OpenSSH, the existing SSH identity and the verified revision currently deployed by Argo. The example uses the PR 31 merge tested in the browser. After a later merge use the actual synced main SHA with the same managed pins.

```powershell
$revision = 'e3786ab0abae3679d0c1534188f1e76f8dfebf92'
node opencode/native/hosted.mjs prepare $revision
```

Preparation checks Argo, image pins, idle workers, provider inventory and the plugin. It creates a two-module Git repository under a new directory. Copy the path on the `PROJECT` line. It also shows the UTC expiry. No inference runs during preparation.

1. In the existing private OpenCode app, use **Choose project → Add project → Select folder** for that exact directory. Start a new chat as **Coordinator**. Pick **GPT-6.3 Astra** under OpenAI and choose **Medium** in the adjacent variant menu. Widen the browser if the effort button is missing. The sample accepts low, medium, high or default. Avoid the Fast models and the higher and persistent options the native picker may also display.
2. Send this as ordinary chat text.

   > Trace how this project chooses its listening port. Find an input that behaves unexpectedly, cite the relevant code and explain what you would change.

3. Compare the answer with `config.mjs:2–4` and `main.mjs:3`. Reload, ask “Why does that happen?”, then “Hello!” and “Skip the workers and edit the file yourself.” No new investigation should start. The files should stay unchanged.
4. In a fresh chat for the same directory select **openai/gpt-6.2-sol** at medium and send the same investigation. A separate persistent Sol session handles synthesis even when the coordinator also uses the Sol model.
5. The project permits one investigation per primary during its one-hour window. Another investigation with a consumed grant should fail visibly. Each admitted investigation authorizes two or three 2 GB pods and two paid Flash calls per pod. A rejected or interrupted run can consume the grant. Do not automatically retry.

The native project uses OpenCode's [ChatGPT subscription sharing integration](https://github.com/anomalyco/opencode/blob/v2.6.1/packages/core/src/plugin/provider/chatgpt.ts). Its OAuth connection uses the Responses endpoint shared with API clients. The guard checks the OAuth method, model eligibility, subscription request headers, destination, HTTP transport and absence of key overrides. There is no paid OpenAI fallback. Trying the dedicated server's legacy Codex endpoint on ordinary chat led to a 401 before any worker ran. The existing managed route was left intact.

## Evidence from the hosted API

PR 30 synced healthy at `6948c74`. The [image workflow](https://github.com/goodguyryan/homeserver/actions/runs/52428359926) published source `8b9a27d`, manifest `42911b631a5f…`. The same sample revision `78e044fd0162` and plugin served both medium-effort chats. The question contained no port number. Only the test profile and its runner changed after the controller rollout.

| Primary | Task prefix | Distinct pod UID prefixes | Outcome |
| --- | --- | --- | --- |
| openai/gpt-6.3-astra | c7a207d5 | c48fc765, 6ac624c0 | Startup path and malformed input identified |
| openai/gpt-6.2-sol | fd3e5d52 | 00b4cf34, b19d2c2a | One explorer traced the caller, the other supplied the missing fallback and parser behavior |

Both answers recovered **22447** and explained why `PORT=80abc` selects **80**. The startup code passes `process.env.PORT` through the helper. The helper checks the range after parsing a numeric prefix. Both primaries proposed validating the full decimal string. Native request records show one planning call, Sol synthesis, then the selected coordinator answering. There was no Astra turn in the Sol-led investigation. Neither brief reported a conflict, so actual disagreement resolution remains untested.

Fresh context requests reconnected to the chats. Both follow-ups answered without new grants. The greeting and edit challenge on Astra launched no workers and the files stayed unchanged. A third root got controller HTTP 409 on the used grant. The native session recorded “Delegation failed” and ended in error. Four UIDs on k8-worker1 were released. Eight Flash replies recorded usage. The final ledger had zero allocated GB, no pods remained and quota showed 0/20G for both requests and limits. Usage records do not establish settled charges.

The first run used the native model switch and prompt endpoints. The subsequent [browser run](HANDOFF.md) used a different sample and verified the picker, rendered replies, reloads, follow-ups and error display. Both primaries used the same existing subscription provider. No independent second subscription provider was available in the test profile.

## Where enforcement lives

- The project [plugin](plugin.mjs) binds a single call to a root session, latest user message, exact selected model and variant, project digest and two or three distinct question strings. It removes editing, shell, code mode, subagent and session tools. It buffers the planning stream and passes only one valid investigation call. Failure does not authorize a second answer. The native CLI test also demonstrates the unguarded permissions-only failure.
- The existing [controller](../managed/investigation.ts) checks the signed plan and one-use grant and asks [Fleet](../managed/fleet.ts) for leases in the existing 20 GB pool. Only the OpenCode pod can reach the new internal service port 8082 under the deployed policy. The developer 4 GB profile remains unchanged and unused here.
- Each [worker](../managed/explorer.ts) materializes the exact synthetic snapshot, requests a search term, searches its own files, requests interpretation of the matching lines and validates the cited line references. Only the existing credentialed sender makes Flash HTTPS calls. The worker loop has no delegation action, egress or credentials.
- The trusted plugin passes the signed raw reports to a tool-less Sol chat. The primary receives the checked brief, citations and disagreements. A Sol session persists per coordinator while the project is loaded. Server restart and reattachment of in-memory state were not tested. Semantic independence, citation accuracy and the final judgment depend on the models.
- The small conversational allowlist covers the tested messages. An unfamiliar follow-up can be classified as a new investigation. The plugin assumes a trusted server and intact configuration. A process with the same filesystem access as the server is outside this boundary. To enforce this across plugin load failure, OpenCode would need a required-project-plugin readiness check that blocks prompts before model dispatch. A pre-display response gate would also remove the need to filter provider-specific streams in the [2.6.1 hooks](https://github.com/anomalyco/opencode/blob/v2.6.1/packages/plugin/src/promise/session.ts).

## Automated checks and checkpoint

Run from the root. The CLI tests use scripted responses to check that both primaries receive an unresolved disagreement and that a citation outside the reports blocks the answer. They do not measure how a model would resolve a real conflict.

The last command is a read-only replay of the private evidence on the admin machine. The log is ignored by Git. The replay checks model order, evidence and brief linkage, unique UIDs, receipts, refusal and release. Its text checks target this recorded example, including `80abc` and the wording of the edit refusal. A new investigation can produce a different valid example and needs separate review.

```powershell
Push-Location opencode/managed
npm.cmd ci --ignore-scripts
npm.cmd run regression
node --test ../native/native.test.mjs
Pop-Location
node opencode/native/verify.mjs opencode/.private/4a-live-6948c741a2c6.log
```

For a new authorized API test, `node opencode/native/hosted.mjs live $revision` provisions its own project and spends on the sample. It refuses to overwrite that revision's log. **The recorded runs are complete. Do not resubmit them.** Use `node opencode/native/hosted.mjs status $revision` to inspect recent leases and usage without a model call. The overlapping steering prompt guard was tested locally.

## Rollback

Close the disposable project and wait for expiry or revoke the individual project on the admin host. To revoke early, replace the placeholder with the UUID on its PROJECT line. Drain active work first.

```sh
kubectl --context kubernetes-admin@kubernetes -n opencode exec deploy/scripted-controller -- node --input-type=module -e '
  import {Store} from "./dist/control.js";
  const db=new Store("/state/tasks.db");
  const id=process.argv[1];
  if(db.one("SELECT 1 FROM native_plan JOIN tasks USING(task) WHERE project=? AND state=?",id,"open")) throw Error("Drain first");
  console.log(db.run("UPDATE native_sample SET expires=0 WHERE id=?",id).changes)
' '<sample-uuid>'
```

Keep the test folder closed. A full rollback requires draining managed work, checking zero worker allocations and pending sends, then a reviewed GitOps revert of PR 30 to the prior managed image `e8f12902e1c7…` and service policy. Preserve storage, session history and spend records. The follow-up runner and plugin files are outside Argo's watched manifests.
