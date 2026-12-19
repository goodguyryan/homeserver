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
