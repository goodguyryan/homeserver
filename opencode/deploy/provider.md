# Managed provider service

## Run a project

1. Sign in as the owner at `/managed/` and open **Development**. Choose a registered Git project and commit, select Astra effort, then describe the change and any acceptance criteria. **Use port validation example** fills in a goal for the bundled project.
2. Read the selected paths, Node test, recipients and limits. Astra and Sol use the dedicated ChatGPT subscription. OpenAI receives the goal, criteria, paths and evidence including the proposed diff. Paid DeepSeek Flash workers receive scoped source, goal, candidate and check evidence. The test script stays in the workspace. No Pro or paid OpenAI fallback is configured.
3. **Save draft** stores the scope without starting work. Loading a draft, pressing Enter in the form, refreshing and reconnecting cannot submit it. **Run live** enables the shared worker pool and commits a single scoped task. The server derives the grant and checks the dedicated connections. Only one project runs at a time. No separate inspection, receipt count, operator approval or manual funding record is needed.
4. Watch **Live requests** for the task ID, workers, checks, independent review, Sol summary and Astra decision. You may disconnect. Open the same page again to see progress. An identical revision, objective, criteria and effort returns the existing task. To submit a different task, change the scope and deliberately click **Run live** again.
5. After acceptance, download `candidate.diff` and `PR.md` from the task. Verify the candidate digest matches the tests, review and fresh replay. Review and merge separately. The service never pushes the patch.

The server grants 30 minutes, up to nine attempts across at most three developers, at most 78 model calls total and at most 30 Flash calls. Each worker has its own session. The pool has 20 GB with 2 GB and 4 GB reservations. No monthly or per-run spending cap applies to owner projects. Anyone with the owner login can incur charges. Restrict access accordingly.

**Cancel** stops one task. **Pause sends** blocks further sends and new launches until **Resume live**. Resume does not restart prior tasks. **Emergency disable** persists across restarts and cannot be cleared from the UI. Wait for worker releases before rolling back. Cancelled or interrupted calls can still cost money.

If a blocked project shows **Resume live from Astra’s saved plan**, the original plan was sent and no later turn or Flash charge was recorded. Confirm once to check that answer against the original account, session, prompt and send record. This opens a fresh 30-minute window on the same task with unchanged call and attempt limits. An unverifiable answer stops the task. Refreshing, restarting and clicking **Run live** on the same scope never trigger recovery.

The composer keeps unsent goals and criteria separate for each project and revision while the tab is open. Use **Save draft** to retain them across reloads.

When Sol reports conflicting findings, Astra must state a resolution tied to those findings before the developer can be authorized. A stop, missing response or mismatched reference blocks the task. A tester or reviewer may return a single evidence hash directly or in a one-item list. The gate still checks the exact log or patch digest, worker, task, attempt and revision. Sol sees the original report.

For older blocked requests, **Ask Astra to resolve disagreement** offers a separate decision after an empty response to a conflicting brief. **Continue from verified test evidence** rechecks a passing first attempt that stopped on the single-hash representation. Both require owner confirmation, keep earlier sends and limits, and open one fresh 30-minute window. Neither action accepts a patch. If the project and goal do not match, correct the goal before running it. Never resubmit an uncertain send.

### When Astra declines a tested patch

A final refusal stays attached to that candidate. Within the existing limits, Astra can separately request a specific correction or stop. Its decision must reference the exact goal, earlier resolution if any, candidate, replay and Sol brief. A missing or invalid decision stops the task. A correction requires a new developer session and grant. Each replacement must pass the registered test, independent assessments, fresh test replay and a new Astra acceptance decision. The controller rejects previously declined candidate revisions.

An older blocked first attempt may show **Ask Astra to request a correction or stop**. This requires a completed refusal, verified checks and released workers. Confirming once opens a 30-minute window for the same task, retaining all previous calls, attempts and worker grants. Reloading does nothing. If Astra stops, review the scope before deciding whether to submit a different request.

## Before rollout

Review the rendered changes against main. The existing controller, worker environment and admission image must all use the same new digest as the installer and sender. The ordinary OpenCode manifest stays byte-identical. The separate CLI uses its existing pinned 2.6.1 image. The additional deployment has no Service, Ingress or service account token. Its policy denies inbound network traffic and permits cluster DNS and public IPv4 HTTPS. It does not provide a DNS name allowlist. The sender fixes the DeepSeek destinations. The plugin checks the exact ChatGPT responses URL and primary request. No worker or controller egress is added.

The trusted sender needs read/write access to the existing controller database, including its private records. A second pod can use the same ReadWriteOnce [volume on the same node](https://kubernetes.io/docs/concepts/storage/persistent-volumes/#access-modes). The verified local-path claim pins both pods to that node. Use this setup only on a local filesystem with SQLite locking. The OpenCode container has no state or Flash mount. The sender has no OpenCode home or Kubernetes token. An independent retained 1Gi local-path claim stores managed OpenCode credentials and sessions. The ordinary 64Gi claim is never mounted. The installer generates two random secrets for the lifetime of the pod. Neither enters Git.

## After owner merge

Verify Argo sync and health at the human-approved merge revision, the five managed image references, all retained claims, ordinary chat, the controller and sender on the same node, worker quota and isolation. Check the queue, active tasks, holds and reservations before making any new request. Do not repeat a sent call to recover missing evidence. Use the managed preflight and existing network check during a drained rollout.

## Dedicated account setup

Skip this section for a configured server. The dedicated OpenCode home is independent of ordinary chat. Login and key provisioning happen once, outside a task. Keep login codes and credentials out of chat, Git and logs.

Run the following on the verified admin host only. The login uses the installed CLI's ChatGPT device method and the dedicated server's loopback address. The CLI prints a private one-time login code in the interactive terminal.

```sh
kubectl --context kubernetes-admin@kubernetes -n opencode exec -it deployment/managed-provider -c opencode -- sh -ec '
  export OPENCODE_PASSWORD="$(cat /managed/rpc)"
  cd /managed/empty
  exec opencode auth login openai --method chatgpt-headless --server http://127.0.0.1:4196
'
```

Use the existing secret-management process for a Secret named `managed-flash` with a single field `key` in the opencode namespace. For a new Secret only, a private Bash terminal can take the value without command history or a temporary file. The command fails if it already exists.

```bash
(
  set -eu
  set +x
  read -rsp 'DeepSeek key: ' key
  printf '\n'
  test -n "$key"
  printf %s "$key" | kubectl --context kubernetes-admin@kubernetes -n opencode create secret generic managed-flash --from-file=key=/dev/stdin
)
```

Allow time for the optional volume to refresh. Never restart an active sender to pick up credentials. Check the dedicated connection again. The following shell function runs only in the trusted sender. Keep reports private.

```sh
managed_sender() {
  kubectl --context kubernetes-admin@kubernetes -n opencode exec -i deployment/managed-provider -c sender -- node dist/provider-main.js "$@"
}
managed_sender probe low
managed_sender audit
```

Use `managed_sender probe high` for a local route check and `managed_sender inventory` for read-only [model listing](https://api-docs.deepseek.com/api/list-models/) and [balance](https://api-docs.deepseek.com/api/get-user-balance/) checks. The sender performs the latter checks when binding the first principal of an owner task. It accepts one available, positive CNY wallet alongside other currency rows. The OAuth model can repeat the exact subscription URL and the bundled integration headers. The final request guard still verifies the actual route and binding before each release. A connection check alone cannot establish model entitlement or a successful inference.

## Usage and reconciliation

The Development page shows observed usage and separates settled CNY from unresolved reservations. See `managed_sender audit` for private evidence. The conservative reserve uses 1,048,576 input and 4,096 output tokens at 200 and 800 fen per million, rounded up to 213 fen per Flash call. Check [current pricing](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) when maintaining these rates. A hold is not a bill. Use `managed_sender settle` with the request id, integer fen and authoritative receipt on stdin only when those records exist. Token counts and balance changes cannot settle a request. Pending holds stay recorded across runs.

## Register a reviewed project

Skip registration for the built-in port example. For other repositories prepare a private bundle from a trusted Git checkout using the reviewed commit and exact relative paths. Run from `opencode/managed` after the TypeScript build. Keep the destination outside the repository.

```sh
node dist/pack.js "$bundle" git "$repo" "$checkout" "$commit" "$test" "$source1" "$source2"
```

The second source is optional. The supported profile contains one or two regular UTF-8 source files with LF endings, up to 8192 bytes combined as JSON, and one reviewed, self-contained `.test.mjs` file up to 8192 bytes. Supply the full commit SHA. Check the selected bytes for sensitive information before transfer. Only the selected blobs are included. Uncommitted changes, Git history and credentials stay outside the bundle. This first runner supports Node tests with built-in dependencies, no package installation or arbitrary command. The isolated tester runs with a five-second limit and bounded output. A missing dependency fails the check.

On the verified admin host with private access to the approved bundle, run `managed_sender register < "$bundle"`. Verify the returned snapshot hash against the preparation output. The same repository and revision cannot be rebound to different files. The private database retains project inputs and run evidence. Keep its storage and backups private.

## Recovery

Use the task ID to find progress and check the displayed provider error or failed stage. A guard refusal, HTTP error or timeout can leave a missing reply. A stopped task never restarts on reload. Reconcile it before considering another deliberate submission.

On an interruption inspect the durable development, provider_queue, native_sends, native_usage, canary_wire and liability records before taking any action. A claimed request is never dequeued twice. Sender restart pauses admissions and fences unfinished jobs. Cancellation cannot erase sent costs. If the rollout degrades service, pause admissions, drain and verify the queue, keep the ledger and all three claims, then revert the deployment through human-reviewed GitOps to the previous controller, worker, admission and provider pins. The managed account claim carries prune and deletion protection. For a digest-only rollback, retain the provider deployment and policy. Verify the running digests, service health, disabled admissions and ledger after sync.
