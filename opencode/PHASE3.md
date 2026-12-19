# Phase 3 — scripted workers

## Baseline

Clean working-branch at 4a514bca897f32e9b97313c75683f8fc0e37bbf1, also
on origin. Fetched main b1591af451fb43e1f975680e82f375bc774635df already
includes Phase 1 and Jellyfin through ff51b4b. Merged main into a new
codex/opencode-phase3 branch, preserving main's website changes. The
pre-Phase-3 diff is exactly 26 Phase 2 files.

Windows Node 22.15.0, installed locked dependencies, npm test (including
tsc) 17 passed, 0 failed in 143.7 s. npm run check and npm run lint passed.
npm run demo and npm run request against committed greet.mjs passed both
exportCandidate git apply --check calls. No Phase 2 repair needed.

managed.ts opens an isolated 2.6.1 process. entry.dispatch checks a completed
Astra turn and imports approved HEAD blobs. Control persists grants, turns,
attempts and verdicts. Local supplies session replies. workflow creates
developer copies, applies work.apply both there and at integration and calls
work.check locally. project.snapshot owns SHA-256 over revision, Git diff and
contents. gates rechecks both verdicts and the snapshot around Astra approval.
publishLocal writes the draft and patch. SQLite and files survive coordinator
exit, uncertain side effects are not automatically safe to retry. The original
loopback stub has no upstream and uses dummy keys and an allowlisted environment.
Proxy settings alone cannot enforce process isolation.

## Work log

- 3.1 First ran slice.test.ts alone. Independent disposable directories for
  developer and tester, no local apply/check fallback. Local and split
  executions matched digest, patch, verdicts and attempts. Dirty input
  preserved. This was an in-process boundary test.
- 3.6 Private Tailscale OpenCode /api/info returned 401 unauthenticated.
  Local default context is unrelated and was not used. Disposable test
  context k3d-oc-p3-61cc uses its own ignored kubeconfig.

## Recovery checkpoint after 16802ac

- Review branch codex/opencode-phase3 and origin both at 16802ac739e91de65fdeefcaff68c953dc664cc6.
  Main unchanged at b1591af. No PR at the time of recovery. Untracked
  deploy/preflight.sh was the only pending work. No live resources changed.
- 3.2–3.3 SQLite stores queue, generations, UID, leases, dispatch, evidence
  and simulated charges in one controller file. The deterministic handler
  uses the Phase 2 workflow and decision scripts. Pod sessions process
  bounded inbound HTTP. UID-preconditioned deletion signals finish.
  An unanswered create retains capacity until observed or independently
  resolved. The next verifier gets headroom while a developer stays alive.
- 3.4 Local k3s network policy allowed a startup connection before later
  probes were denied. Added a fail-closed Linux syscall filter before Node.
  Both immediate probes using the filter failed with EPERM, including
  outside the policy. Default deny egress, restricted Pod Security and
  namespace-matched admission policy tested locally. A developer requesting
  2G was denied. No live enforcement evidence.
- 3.5 Windows npm test rebuilt and passed 34/34 in 116.45 s. Type check,
  Prettier, diff checks, actionlint, 13 rendered resources and 17 Linux
  image tests passed. Full 20G scenarios are simulation only.
- Real disposable k3d, v1.31.5+k3s1. First run 79f4ca00 cancelled after
  an ambiguous create. Fixed API request framing and handling, reconciled
  retained reservation after independent absence check. Successful test
  image sha256:95ac0ed23dd401e26ca3a998e5ca5c000e70b70b1c300c0c2f74d74bfa891619.
  Task 59dcad36-fa2a-404e-9c80-417d64d433ce used five distinct UIDs, including
  developer b9f32212-280c-4f14-9bad-ed1846e67904, tester bbd013e5-5c5f-4583-a6fe-6b5dcab81501
  and reviewer 61d2ebc7-4878-4d99-8b7e-981e781f3d61. Accepted digest
  6adab6b7abc87a9e90fb8ee1db2c2d1f65ca2b126c62de3beddc6b1acdfadbed.
  Task 804acf24 used 1b86113d-47bb-4232-93c2-d55a013d4c63 three times
  then e75ac1e2-e27a-4384-9c2f-8e3bfa98e8bc once. Two 4G test-pool tasks
  accepted, one tester queued 9225 ms. Cancellation, zero pods, both
  quotas at 0/20G, and identical status after a controller restart verified.
  Ignored out/k3d/before.json holds the local traces.
- 3.6 [GitHub Actions run](https://github.com/goodguyryan/homeserver/actions/runs/50435010842)
  succeeded. Pulled managed-sha-16802ac739e9 from the existing package,
  digest sha256:ee52a0c0bb6e3a6d402cc9abe624e01aac121a8d8122337e70dde3016fdbc9ab.
  The final image rollout to k3d was interrupted. Docker and the one-hour
  SSH agent were stopped on resumption. Homelab SSH rejected the offered
  key for the confirmed user. No cluster identity or Argo state verified.
  Next reconcile the local rollout and complete the live preflight before
  promoting static manifests into Argo's watched paths.

### Published-image verification

The previous apply completed. After Docker restarted, k3d retained the
controller PVC and six prior jobs but its API endpoint changed. Updated
only the disposable policy /32 after checking the actual endpoint.
The published digest above ran on the controller and all five workers.
Task 496cb54a-5d70-458e-805a-7ffb975a94f3 accepted the same candidate
in 31.248 s with five Succeeded events. Developer 0089b908-4f2f-4f31-8407-d12e40fbf29a,
tester 6223c0ff-8c5f-4f44-81f6-23e5b3a90796 and reviewer
f8f5e324-5e1d-4479-85bb-dc1822064a5a queued 83, 383 and 107 ms.
Both quota counters returned to zero. Admissions paused and test forward
closed. Local traces in ignored out/k3d/published.json and published-watch.log.
GitHub connector read the completed workflow but declined draft creation
with HTTP 403. Check for an existing PR before retrying.

[Draft PR 20](https://github.com/goodguyryan/homeserver/pull/20) was
created through the signed-in GitHub interface after the connector's
write denial. Base main, head codex/opencode-phase3. Keep it in draft
until the authenticated homelab preflight and reviewed deployment diff.

### Release preparation

Local verification of the pinned ordinary v2.6.1 image with network disabled,
a fresh home and dummy auth returned HTTP 200 for /api/info, / and /managed/.
The latter served HTML. The managed entry is a dedicated handler on a private
ingress prefix, not a chat message or provider plugin. deploy/render.mjs
pins the published digest, takes two verified API addresses and writes
only below ignored managed/out. With disposable addresses all 19 objects
passed strict kubeconform. The only proposed change to the existing
OpenCode file was seven added lines for the private route. No StatefulSet,
original volume, credential or root route change. deploy/preflight.ps1
and preflight.sh passed syntax checks. Await the authenticated target report.

The independent admission race test passed after the combined suite.
Run node --test opencode/deploy/admission.test.mjs after building managed.
Two SQLite clients contested the last 2G across six tasks, one admission
won, and repeated cancellation did not release twice. The live private
health URL also challenged the browser for credentials. No credentials
entered or ordinary conversation submitted.

### Homelab release checkpoint after b86eb10

- Authenticated read-only preflight finished. Private evidence is in
  ignored managed/out/preflight-20261219-154516.txt. Confirmed k8-cp1,
  kubernetes-admin@kubernetes, Kubernetes 1.36.2, the cluster UID and
  the original claim UID. Both homeserver-k8s and homeserver-namespaces
  were Synced and Healthy at b1591af on main. No pending drift reported.
  Only the apps application auto-prunes. No existing worker namespace,
  managed Deployment or managed claim. No homelab writes by the agent.
- OpenCode 1/1, zero restarts, service endpoint on 4096, token mount off,
  original 64Gi local-path RWO claim Bound, private Tailscale ingress and
  proxy running. Original image digest
  sha256:7ef85eac3c6aa4db3c32df80eee8b73d83f7ef0e7c6d0d9b6aafde6c3f8293b3.
  Two eligible nodes had about 31.6 and 24.7 decimal GB of unrequested
  memory and 4845m and 1900m CPU. This measures declared requests only.
  Admission policies and bindings served at v1. Admin list/watch allowed.
  Proposed worker unable to create pods or read Secrets in preflight.
- Promoted 13 static resources to apps/opencode-managed.yml. Keep the
  protected namespace in the same Argo application for ordered sync.
  Wave 0 namespace, 1 restrictions and permissions, 2 dedicated server
  and protected 2Gi state, 3 private ingress. Only two observed /32 API
  addresses allowed. Nine added ingress lines including the wave. No
  planned prune, StatefulSet restart or original storage changes. Two
  renders matched and all 19 objects passed strict 1.36 schema validation.
- The paired network check caught missing per-pod rules on a restarted
  disposable k3d server after an IP change. New connections still succeeded
  under deny. Restored the local API /32 and restarted only that test
  server at its current address. Run oc-net-8c4f80f00409b64b verified
  baseline, Egress denial, recovery, Ingress denial and recovery, each
  on three fresh connections. Quota at 0/20G, worker denied creating
  Pods and Jobs and reading Secrets. All probe objects removed.
  This checks the plugin with tokenless peers in opencode. Inspect actual
  worker selectors and effective policy separately. Live enforcement,
  authenticated route, deployment and all homelab tasks remain untested.
- Next gate is human merge of PR 20. Verify the actual merged tree and
  Argo revision before live testing. Keep admissions paused until verified.

## Operator and recovery notes

The browser action is an authenticated sibling of the hosted OpenCode UI.
It uses the existing private host and opencode-auth reference. No prompt
is delivered to the ordinary server. The managed runtime calls the same
script functions directly in fresh fixture workspaces. It does not start
the Phase 2 CLI or connect to an upstream model server. Astra and Sol
are deterministic controller roles. Explorer and reviewer inspect input
in memory, developer writes its own file and tester reconstructs the
candidate and runs fixed checks on stdin. The server rechecks bytes,
Git diff and digest and writes a local draft. A changed candidate needs
new checks. The correction scenario injects three failed reviews.
The queue scenario caps only its group at 4G, retires its single-shot
developer after receipt and leaves the namespace ceiling at 20G.

- Before activation, use the verified admin host. From the repository root
  run `.\opencode\deploy\preflight.ps1`. Optional parameters are
  `-Login`, `-IdentityFile` and `-Context`. Keep credentials local.
  Stop if any cluster identity, version, ingress, storage, permission,
  capacity, network plugin or GitOps check is inconclusive. Check both
  applications for drift and pruning, including unrelated pending changes.
- Render only with observed addresses using
  `node opencode/deploy/render.mjs <service-IPv4> <api-endpoint-IPv4>`.
  This assumes one stable IPv4 API backend on 6443 and a tailscale
  namespace. Verify those assumptions and policy support before promotion.
  Review the generated files against current main. Only the new managed
  file and the ingress prefix and wave belong in k8s. The original workload and its
  claim should have no changes. Keep namespace creation and controller
  startup ordered and ensure the new PVC is protected from prune.
- After human merge, watch the two Argo applications reach the actual
  merged SHA. Confirm the exact image IDs, new 2Gi claim, original PVC
  identity, private auth, existing profiles, quotas and denied connections
  against a controlled in-cluster endpoint before enabling fixtures.
  After confirming the UI is paused, run
  `.\opencode\deploy\check-network.ps1 -MergedSha <full-sha> -Preflight <original-report-path>`.
  It checks both eligible nodes sequentially and records an ignored report.
  If interrupted, inspect the printed opencode-probe label in opencode and
  remove only that run's probe Pods and NetworkPolicies if still present.
  The dedicated controller starts paused on a fresh database. Pause
  persists across restarts. Never enable general repository traffic.
- Once deployed, open `/managed/` on the existing private OpenCode host.
  Start a worker watch before submission. Select **Standard run**, choose
  Astra effort, and click **Run fixture** with this exact request.

```text
Manage {"edits":[{"file":"greet.mjs","find":"Hello","replace":"Welcome"}]}
```

  Use **Recent tasks** and **Worker trace and checks** after reconnect.
  A standard task shows two flash workers, developer, tester and reviewer,
  all with separate UIDs. Check the patch, draft and digest. **Cancel**
  fences an unfinished task. **Pause admissions** stops new work.
  Check actual pod disappearance and quota usage independently. Failed
  packet payloads expire after 24 hours once released. The controller
  retains task history, accounting holds and accepted artifacts on /state.
  Never free an unknown creation based on elapsed time. For an independently
  resolved cancelled create with no UID or delivery, the authenticated
  POST /managed/resolve requires paused admissions, the exact name and
  confirmed=true. It performs another namespace list before release.
- Rollback via human-reviewed GitOps only. Pause and drain or cancel owned
  synthetic runs first. Remove the added ingress path and controller
  workload, then its worker permissions and policies after verified drain.
  Preserve namespaces, PVCs and credentials. Check ordinary private health
  and the original volume identity again. No global prune or sync.
- Keep all real inference blocked. Subscription-only routing, no paid
  fallback, agreed billing timezone, authoritative CNY settlement, complete
  shared coverage and compulsory enforcement for helpers, retries,
  compaction, failures and cancellations are still prerequisites.
