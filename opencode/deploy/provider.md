# Managed provider service

Only the built-in two-file read-only profile is connected. Keep both admissions paused for rollout. A Git review, an account login and a live test approval are separate actions.

## Before rollout

Review the rendered changes against main. The existing controller, worker environment and admission image must all use the same new digest as the installer and sender. The ordinary OpenCode manifest stays byte-identical. The separate CLI uses its existing pinned 2.6.1 image. The additional deployment has no Service, Ingress or service account token. Its policy denies inbound network traffic and permits cluster DNS and public IPv4 HTTPS. It does not provide a DNS name allowlist. The sender fixes the DeepSeek destinations. The plugin checks the exact ChatGPT responses URL and primary request. No worker or controller egress is added.

The trusted sender needs read/write access to the existing controller database, including its private records. A second pod can use the same ReadWriteOnce [volume on the same node](https://kubernetes.io/docs/concepts/storage/persistent-volumes/#access-modes). The verified local-path claim pins both pods to that node. Use this setup only on a local filesystem with SQLite locking. The OpenCode container has no state or Flash mount. The sender has no OpenCode home or Kubernetes token. An independent retained 1Gi local-path claim stores managed OpenCode credentials and sessions. The ordinary 64Gi claim is never mounted. The installer generates two random secrets for the lifetime of the pod. Neither enters Git.

## After owner merge

1. Check the actual Argo revision and readiness. Run the managed preflight and then the existing two-node network check using the verified admin host and explicit context. Confirm the controller and sender are co-located, the original claims and ordinary session are intact, the provider account claim is bound, both admissions are paused, the queue is empty and the worker quota is clear. Inspect all unresolved holds. Run one controlled scripted greeting regression only after these checks. Verify the original history and pause again.
2. The sender's local `probe low` reports the profile hash, selected connection fingerprints and eligibility. The absence of credentials is expected at first. A ready pod proves only the SDK and guard can communicate. It cannot establish paid or subscription entitlement.
3. If this dedicated account is new, the owner must sign in to ChatGPT on the dedicated server and provision a DeepSeek key there. Keep credentials and login codes out of chat, Git and captured logs. Do not import the ordinary OpenCode credentials.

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

The specific command `managed_sender inventory` performs authenticated read-only GETs to the [models](https://api-docs.deepseek.com/api/list-models/) and [balance](https://api-docs.deepseek.com/api/get-user-balance/) endpoints. It verifies the exact Flash ID and available CNY funding. A private balance snapshot is retained in SQLite. A balance change alone cannot establish individual charges. No startup, readiness, ordinary preflight or web request invokes this command.

## Activation remains a separate decision

Before requesting approval, verify active ChatGPT entitlement for both models, selected effort, the account fingerprints, Flash funding and sharing, pending liabilities, other usage and [current CNY pricing](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/). The configured upper rates are at least 200 and 800 fen per million tokens for uncached input and output. A full-context reservation at these rates covers 1,048,576 input and 4,096 output tokens, rounded up to 213 fen per Flash call. Two calls reserve at most 426 fen at these rates. There is no monthly Flash cap. No paid OpenAI fallback, Pro, external tools or project data are permitted.

Only after specific human approval, a trusted operator can submit a private JSON record on standard input to `managed_sender approve low`. No web setter exists. The record must carry the exact plan fields from the probe, the matching OpenAI account and Flash fingerprints, an approval reference, verified entitlement evidence, UTC epoch millisecond start and end, and the owner's chosen run limit in fen or explicit null. The nested funding record requires the Singapore month, CNY currency, confirmed isolation, reconciliation reference and expiry, current peak prices and price expiry. See `authority.ts` and `spend.ts` for the exact schema. The command repeats account checks before atomically creating the grant. Do not store the record in this repository. Never use a demonstration record as consent.

With the worker pool enabled and the matching approval active, submit the fixed inspection in Development. Use the approved effort. Expected maximums are five Astra decisions including planning, one Sol consolidation and two Flash reads. Astra must get the verified port mismatch and two citations without the raw worker reports. There must be no patch or project execution. Check the native and Flash receipts, pod identities, releases and provider-side billing. Pause the worker pool separately. Use `managed_sender pause` to stop admissions and `managed_sender audit` for private evidence. The UI also supports cancellation and emergency disable. Only settle paid requests against authoritative per-request records using `managed_sender settle` with id, integer fen and receipt on stdin. Unknown bills remain reserved. Do not reissue a missing result.

## Recovery

The Development view shows a matching unused inspection grant only for its selected effort, files, revision and objective. The shared worker pool must also be available. An empty grant list during an active request is expected. Find the existing task after reconnecting. Use the task's observed response counts and the sender audit to investigate a missing reply. A release with no observed tokens can still leave a financial obligation. The worker peak is computed from overlapping reservations, and the elapsed time ends at the terminal controller decision, before final pod cleanup.

On an interruption inspect the durable development, provider_queue, native_sends, native_usage, canary_wire and liability records before taking any action. A claimed request is never dequeued twice. Sender restart pauses admissions and fences unfinished jobs. Cancellation cannot erase sent costs. If the rollout degrades service, pause admissions, drain and verify the queue, keep the ledger and all three claims, then revert the deployment through human-reviewed GitOps to the previous controller, worker, admission and provider pins. The managed account claim carries prune and deletion protection. For a digest-only rollback, retain the provider deployment and policy. Verify the running digests, service health, disabled admissions and ledger after sync.
