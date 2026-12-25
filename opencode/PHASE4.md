# Managed OpenCode Phase 4

**25 December 2026 · [PR 22](https://github.com/goodguyryan/homeserver/pull/22) follows [PR 21](https://github.com/goodguyryan/homeserver/pull/21). Live admissions paused.** Scope ends at 4.4. Preserve ordinary chat, private routing, data claims, fixture history and the scripted regression. No model substitution, Pro, publication of generated code or automatic merge.

## PR 22 release candidate

The [managed image build](https://github.com/goodguyryan/homeserver/actions/runs/51768889069) used source `1ae621937b94c691a7f3e661472c815681e57e80`. GHCR confirmed the source and revision labels, linux/amd64 platform and user 1000:1000. The image passed 28 offline container tests, the outbound denial check and three isolated synthetic project cases.

The controller, worker and admission policy pin `sha256:05078a36196d6885e32f72a358714e83f7893631fdecb65fbfd10a37fe21fc82`. The renderer and isolation probe use the same digest. Both rendered manifests matched. The only watched changes from PR 21 are the three managed image pins. For rollback, restore all three to `sha256:8be193536a426f3f942a786cce2f5a64e36e10925c515664a9de46fffde57851` through a reviewed GitOps revert, preserving both claims and the ledger.

Keep both admission switches paused and the pool drained for rollout. After human merge, verify Argo sync, runtime digests and health against the merge revision before running the isolation probe and scripted regression. PR 21's cluster evidence below applies only to its image.

## Pre-merge revisions and checks

The clean initial checkout was codex/opencode-phase3-acceptance at 026d9159c84944a4e86a43b876ba6f37b8ccfa74. Keep its two local handoff commits private. The implementation branch codex/opencode-phase4-review starts at watched main 7aeb7ce1d7159e81064d0d75083e563cb7001a5f. First local implementation commit 5c9a4fba466fe3b374b22df167b36d1d867d8ffe. The initial approvals covered review publication and image builds. The later owner merge did not grant private-code disclosure or live inference approval.

Two matching operator preflights on 25 December verified private ingress, both Argo applications healthy and synced to main, both image digests matching the pins, ready pods without restarts and both claims bound. Admissions paused, no active jobs or grants, all leases released, worker pool empty. Each task state and digest matches the earlier dashboard. The outstanding simulated charge remains simulated. No managed liability table is deployed. The policy objects were present. The probe did not exercise packet filtering. Both rendered manifests matched the watched files.

## Status and gates

### DeepSeek Flash policy update

The owner removed the expenditure limit for DeepSeek Flash. The managed and benchmark paths have no monthly Flash ceiling. In a trusted run approval, `fen: null` means no monetary cap for Flash. A numeric value still enforces that specific run's limit, including zero. Missing or malformed amounts are rejected. No existing approvals, policy state or ledger records are rewritten. The separate scripted demonstration retains its synthetic budget.

Continue to report charges and unresolved holds by Singapore month. Do not treat the absence of a cap as available provider credit. Pricing, CNY settlement, approved data scope, call counts, expiry, cancellation and the emergency stop still apply. This change grants no live run or disclosure permission. Paid OpenAI fallback and Pro remain disabled. The deployment evidence below describes PR 21, which predates this change.

The local policy regression passed 49 tests, the admission test and the demo. Synthetic Flash charges crossed the former threshold and both managed and benchmark requests continued recording holds. A separate race against one explicit run cap admitted only one of two competing requests. A local UI check verified the uncapped label and disabled submission. No live calls were made.

| Step | Implemented and tested offline | Required before live use |
| --- | --- | --- |
| 4.1 | The Flash ledger records Singapore calendar months, durable holds and settlement separately from simulated usage. Optional per-run monetary limits and mandatory call limits are checked atomically. | Verify account binding, prices, CNY settlement and request controls. Trusted operator provisioning stays outside the web interface. |
| 4.2 | inference.ts inspects 2.6.1 metadata and binds controlled Flash turns to grants. Tests use a fake HTTPS transport and real local OpenCode sessions with loopback responses. The installed and hosted catalogues list the three requested IDs. The hosted inventory shows one expected OpenAI OAuth connection and one DeepSeek key connection. | Prove entitlement and actual subscription-only selection for both principals at the wire, fence retries and implicit traffic, and connect a trusted sender outside the dispatcher. The gate rejects even a matching OpenAI label. No live provider or worker bridge configured. |
| 4.3 | desk.ts, hosted.ts and ui/ provide a private composer, scoped requests, status, cancellation, deduplication and stored results. Scripted fixture remains separate. | The production composition has no approved assignments. Verify a browser submit, disconnect, reconnect and cancel on the private host after release. |
| 4.4 | engineering.ts, candidate.ts, fleet.ts and contract.ts exercise grants, two explorers, Flash proposals, independent tests and review, Sol consolidation and Astra decisions. Three developer sessions of three attempts maximum. New revision invalidates approvals. Patch applied to fresh scoped trees and tests repeated. | Production workers accept the two built-in synthetic reads only on the new path. Project execution remains restricted to offline tests. Approve a pinned repository and command profile, verify pod resource limits, run independent real checks and matched live comparisons. Exhaustion stops the new workflow. Direct Astra implementation remains disabled. |

Worker traffic stays on the existing controller-initiated channel. Keep the 2G/4G profiles, 20G pool, verifier headroom, network denial and /isolate. No credentials in worker pods. The test profile currently supports one or two scoped UTF-8 files plus one Node test module. The module gets 5 seconds, 32 KiB output and a 128 MiB JS heap. Node permissions alone are insufficient isolation for untrusted projects.

## Evidence and repeat

From opencode/managed with the locked npm dependencies on Node 22, run `npm.cmd run regression`. This checks TypeScript, formatting, build, controller, worker, admission race and demo. Baseline 34 tests and one admission check passed. After a timeout under load, the native marker wait was extended. The resumed full run passed 44 tests plus admission and demo. An unordered check display was corrected. Second pass adds migration, late evidence and interruption coverage. Run `node --check ui/app.js` and `git diff --check origin/main..HEAD` as separate checks.

The synthetic loader tasks cover a trivial label, port validation and a multi-file default. The hidden zero-port case rejected the first proposal, then a correction in the same developer session passed fresh checks. comparison.ts checks matched criteria and includes failed spend. Single-model controls replay deterministic solutions. All offline arms use doubles. Live quality, account usage, subscription consumption, elapsed and queue time, allocation and cost per accepted task remain unknown.

[OpenCode provider guidance](https://opencode.ai/docs/providers/) describes ChatGPT sign-in. [OpenAI authentication](https://developers.openai.com/codex/auth/) distinguishes subscription and key access. Neither a catalogue match nor a displayed zero cost establishes the actual route. [DeepSeek peak pricing](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) and the [chat API](https://api-docs.deepseek.com/api/create-chat-completion/) informed the offline bounds. Using 1,048,576 input tokens at 2 CNY per million and 4,096 output at 8 gives a rounded 213 fen hold. Revalidate rates before use. The [balance API](https://api-docs.deepseek.com/api/get-user-balance/) reports currency and funds. [Prepayment terms](https://cdn.deepseek.com/policies/en-US/deepseek-open-platform-terms-of-service.html) do not establish exclusive consumption or the monthly spend.

## Resume, walkthrough and rollback

1. Reconcile Git, PR, CI and registry before retrying publication. Check the ignored private checkpoint. No real inference requests were made here. Never infer free headroom from this file. Run the read-only preflight with -Managed in the verified context. Reconcile tasks, grants, leases, provider records, holds and approvals before any side effect. Never repeat the UID-specific recovery.
2. Before merge, compare the reviewed render with the current Argo revision again. Confirm both admission gates are paused, the queue drained and the claims bound. Obtain human Git approval, verify sync, claims, policies, capacity, both routes and scripted regression with live off. No image promotion until these gates are reviewed.
3. Open the private /managed/ route. Choose Scripted fixture for the disposable greeting regression. Choose Development to review scope, select effort and describe behavior. Submission stays unavailable until the trusted integration and a matching approval exist. First canary must be read-only on two synthetic files. Present providers, recipients, inputs, cases, calls, time, maximum exposure and stop conditions for explicit approval first. State whether an individual run cap applies. Real code and comparisons require separate covered scope.
4. On unexpected traffic, accounting drift, service degradation or isolation failure disable sends, stop admission, preserve in-flight reservations and reconcile workers. Roll back via a reviewed GitOps revert to the last verified digest, retaining both PVCs and all evidence. Never replay the one-time recovery script.

## Second verification

The repeat regression passed 45/45 plus 1/1 admission and the scripted demo. The migration test opened a disposable copy, preserved the legacy simulated hold, fenced cancelled and interrupted jobs, and left the original database unchanged. Duplicate late usage no longer changes a settled outcome. TypeScript and UI formatting, JavaScript syntax, manifest comparison and Git diff checks passed.

The CI worker subset passed 25/25 locally with NODE_ENV=production. No container build was performed. Offline observations cover all three cases in each arm. Both single-model doubles passed 3/3 in three attempts each. Hybrid passed 3/3 in four attempts with the injected failure and a sampled peak of 8G simulated allocation. No live measurement or conclusion about model quality follows from these results. Keep live calls disabled.


## PR 21 release history

The controller, worker image and admission policy in PR 21 used the same [verified build](https://github.com/goodguyryan/homeserver/actions/runs/51760237840) from 9a3be0772043562f5b72b782abbdf20726d82bd2. GHCR reported linux/amd64, user 1000:1000 and the matching source revision.

- Candidate digest is sha256:8be193536a426f3f942a786cce2f5a64e36e10925c515664a9de46fffde57851.
- Last verified deployed digest is sha256:ee52a0c0bb6e3a6d402cc9abe624e01aac121a8d8122337e70dde3016fdbc9ab. Restore all three references together for a reviewed rollback. Retain all ledger tables and claims.
- The watched diff from 7aeb7ce is exactly three digest substitutions in k8s/apps/opencode-managed.yml. Ordinary OpenCode and all routes, policy restrictions, worker limits and storage are unchanged. Both YAML renders matched. The probe now accepts the managed inventory report, checks the durable pause and drain state, and includes the previously verified isolation checks. It has only been syntax checked for this release. Do not run the rollout probes before human approval and sync.
- The follow-up regression passed 47/47, admission 1/1 and the scripted demo. In CI, 26 tests passed with networking disabled. Three additional synthetic cases passed under /isolate with a read-only root, 64 MiB temporary workspace, 2G and half a CPU. They exercise the worker process boundary with simulated Kubernetes.
- A fresh authenticated HTTP client retrieved the same read-only result after disconnect and duplicate submission. This used loopback OpenCode 2.6.1, simulated providers and two simulated worker sessions. No browser or live account verification is implied. Each worker saw one synthetic file. Five Astra prompts, one Sol prompt and two Flash prompts were observed. No developer, test command or patch was permitted for this case.
- The [pinned OpenAI provider plugin](https://github.com/anomalyco/opencode/blob/v2.6.1/packages/core/src/plugin/provider/openai.ts) distinguishes ChatGPT methods and configures a subscription route. [Provider settings](https://opencode.ai/docs/providers/) allow multiple transports and retries. The metadata probe rejects overrides and requires a matching model and effort. It never attests actual traffic. No OpenAI sends can pass the live gate. Controller prompt limits supplement the per-request paid ledger. Do not enable native sends without independent enforcement at every actual send, including helpers and retries.
- The development tab reports monthly SGT ledger totals and unknown headroom until funding is reconciled. Stale pricing, expired grants and a controller restart block new work. The deployed composition proposed here has no approved live assignments or provider credentials added.

## Post-merge verification

The owner merged PR 21 at `85ee8cde14f19c93ce7022089d5ea5fb5ecb7967`. Both Argo applications reported Synced and Healthy at that revision. Both renders matched main. The managed controller ran the reviewed image. Ordinary OpenCode retained its pod and image. Both were ready with zero restarts and both original claims remained bound.

The private root responded and unauthenticated API and managed requests returned 401. In authenticated Chrome, Development showed paused admissions, disabled submission, no approved revision, no live requests, zero managed charges and holds, and unknown SGT headroom. The database policy was paused with an unset zone. Reconcile funding and verify the enforced accounting month before activation. Scripted admissions were paused, the 20G pool was empty and all historical task states, digests, released workers, receipts and simulated exposure were preserved.

The post-merge offline regression passed type checking, lint, 47 tests, the admission test and the demo. The demo produced a candidate diff and draft. The three synthetic cases passed in every arm with one injected hybrid retry. These results cover simulated inference only.

### Hosted regression with scripted providers

Both worker nodes passed the merged isolation probe. The worker service account could neither create pods or jobs nor read secrets. On each node the reachable control passed, the isolated process immediately received EPERM without a token, provider variables or state mount, and the temporary ingress and egress policies each blocked three connections. Connectivity recovered after each removal. The script confirmed cleanup on both nodes.

The standard greeting ran once on the private host with high effort selected. A browser reload during execution recovered the same task. Two 2G explorers, one 4G developer, one 2G tester and one 2G reviewer ran across both nodes on the reviewed digest. All five had distinct pod identities and one receipt each. Peak simultaneous reservations reached 8G of 20G. Individual queue waits ranged from 154 to 541 ms. The first attempt passed in 29.489 seconds and the last reservation was released at 31.758 seconds.

The tester and reviewer passed the same candidate with no issues. The draft changed only the greeting from Hello to Welcome. Replaying the displayed diff against the synthetic original in a disposable Git directory passed patch application, syntax and exact content checks. The recomputed digest using the reported base matched the hosted digest. No project code ran and nothing was published.

A separate fixture was cancelled during exploration. Both workers transitioned through ending to released without receipts. No developer started. The dashboard preserved the cancellation and paused fixture after reload.

The final read-only inventory confirmed that both Argo applications remained synced and healthy. Both serving pods were ready with no restarts. The worker namespace contained no pods, both quota counters returned to 0/20G, all 43 leases were released and no unfinished jobs or open grants remained. The six original tasks were unchanged. History now contains six accepted and two cancelled tasks.

The scripted ledger recorded 42 receipts for 45 deliveries. One missing receipt predates the rollout and two came from the cancellation check. The 48 simulated fen include 6 held for those three deliveries. Both admissions were paused. The live ledger showed zero charges and zero holds. This completes the scripted rollout checks. External account usage and monthly headroom remain unverified.

The live canary remains blocked by transport proof, funding reconciliation and explicit run approval. A real repository, commit, scoped files and test profile are still unapproved.
