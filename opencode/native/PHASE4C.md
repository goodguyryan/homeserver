# Native Git changes

## Deployment evidence

[PR 36](https://github.com/goodguyryan/homeserver/pull/36) deployed 4C.0 on main at `53fc7a51606b`. Argo was synced and healthy. The running server (`7caab4851e32`) and controller and sender (`a4ef48773366`) matched their pins. The worker configuration matched the managed pin. The PVC release `1b54483709412366` matched the installed loader, modules and profile. A forced reload produced new setup events for retry and ms.

Six disposable API and workspace checks passed. Seven Chrome prompts across two server lifetimes included five blocked requests with zero provider calls and two recoveries. These used the deployed executable with isolated state and scripted routes. The unprotected absence control returned unverified text. The [guard guide](../guard/README.md) describes enforcement and reproduction. After an idle check, supervised investigation resumed with inference paused. The historical uncertain send remains recorded.

[PR 38](https://github.com/goodguyryan/homeserver/pull/38) deployed the managed image `ad8c23ffd4c5` at `5a1b3eba0045`. The guarded server stayed in place. The controller, sender, worker configuration and allowlist matched the new digest. All three PVC identities were preserved. Release `7d2735afa13d9fda` matched the persistent files after reload. Seven API and workspace checks passed. After fixing timeouts in the private browser driver and waiting for the composer after restart, seven Chrome prompts passed again with five blocks and two recoveries.

The first hosted import-audit task used Sol at medium effort and a separate Sol evidence session. Two explorer pods completed with four accounted Flash replies. The baseline tester was rejected before receiving a pod UID. The manifest used a 64-character task ID in the 63-character Kubernetes run label. The repair encodes all 32 bytes in a shorter label for change tasks and keeps the original ID in the ledger and worker protocol. UUID labels remain unchanged.

[PR 40](https://github.com/goodguyryan/homeserver/pull/40) deployed the label repair at `a865c38cc091`. Controller, sender, worker configuration and admission policy matched `261e83400fb4`. The server, three PVCs and workspace release stayed unchanged. Deployed API and workspace checks passed again. Chrome passed seven prompts across two lifetimes. All three project roots reported fresh setup after reload.

The first post-rollout exploration stopped before synthesis. All four Flash replies were accounted for. A separate native session used Sol at medium effort on the same eight-file sample at `2a4b55098f18`. Two explorer pods completed and a separate Sol session consolidated the evidence. The primary authorized parallel verification.

| Hosted stage | Receipt |
| --- | --- |
| Baseline tester | Typecheck and build passed. The original test failed with `321 !== 1`. |
| Developer | A 4 GB worker authored candidate `1d63a088cfabd8ca2a3b9b090fcbb7082f2e6b095f9fb4d8cfc56813ecd79ccb`. |
| Independent tester and reviewer | Separate 2 GB workers passed the same candidate. Typecheck and build exited zero. Two tests passed. |
| Sol feedback | The subscription returned two unrecognized citations. The plugin blocked the handoff. No primary decision, accepted diff, revision or local branch followed. |
| Cleanup | The idle developer timed out after the blocked response. Its task closed with an active attempt in history. Six Flash calls had observed replies. All pods and leases cleared, quota returned to zero, and the original dirty and untracked files remained. |

Development access was revoked, supervised investigation remained enabled and inference returned to paused. The single historical uncertain provider liability is unchanged. Never replay a failed turn.

## Workspace feedback repair

The earlier Sol profile illustrated `R1.1` and `R2.1` for exploration, while verdict packets required `R1` and `R2` alongside evidence hashes. The revised packet places each original verdict under a single evidence ID in the same format as exploration. The profile directs Sol to copy the current required IDs. Validation still requires both reports exactly once. Unrecognized citations stop the decision and surface a feedback error.

[PR 41](https://github.com/goodguyryan/homeserver/pull/41) merged at `c8ac803188ca`. The idle drain checked the existing tasks and liabilities before the workspace refresh. Release `85dcba2d8f9cc1f2` matched the installed bytes and reloaded on all three roots. The server stayed at `7caab4851e32`, the managed image at `261e83400fb4` and all PVC identities were preserved. Eight API and workspace checks passed. Chrome verified five blocks with zero sends and two recoveries over two server lifetimes on disposable routes.

## Hosted acceptance on the PR 41 workspace

The live development demonstration used normal prompts through the native session API, subscription Sol at medium effort and a separate persistent Sol evidence session. The browser checks above covered enforcement. The eight-file public sample had 13,558 bytes of committed inputs at `2a4b55098f18`. Both accepted tasks reproduced `321 !== 1` on that base.

| Stage | Observed outcome |
| --- | --- |
| Initial fix | Two explorers, parallel testing and review. The first implementation failed compilation. The primary requested a correction and accepted `ca755cbef193` after fresh checks. |
| Revision | Three explorers, review first. A test caught empty named imports returning zero. The primary requested a correction. Fresh tester and reviewer pods passed `97e3f4b5b42b`. |
| Presentation | Each accepted answer contained the checked diff, changed files, full digest and draft. Applying each patch to a disposable index over the original files reproduced its digest. |
| Reconnect and keep | The same session retained the revised digest. An explicit keep created a local branch from the pinned base. Its tree matched the verified digest. HEAD, index, tracked edits and the untracked note stayed unchanged. No remote was configured. |

Two intervening turns stopped safely. A developer correction rewrote a protected baseline test. A separate explorer cited a trailing blank line absent from the controller's line inventory. The next request started from the accepted parent after reconciliation. Across all four turns, 31 Flash replies were observed and 27 distinct pods were released. Two blocked queue entries had no provider dispatch. There were no new uncertain provider sends. The access grant was removed and the worker pool returned to zero with supervised investigations enabled and inference paused.

## Explorer line boundaries

Two failed hosted reports each passed pod validation and failed controller validation on one trailing blank citation. The successful demonstration requested nonblank citations. The source repair shares the existing controller line boundary with the worker. The regression checks LF and CRLF files, interior blank lines, trailing whitespace and forged out-of-range references. It needs a separate reviewed managed image rollout. Leave the server and workspace pins unchanged.

## Repeat locally

Use an authorized LF copy of the subsystem with no keys, home directories, databases, user repositories or private operational files. Use Node 22, Git and the locked dependencies. From `opencode/managed` run

```sh
npm ci --ignore-scripts
npm run regression
node --test ../native/*.test.mjs
```

Set `OPENCODE_TEST_BINARY` to the absolute guarded 2.6.1 executable. Then run

```sh
node --test --test-concurrency=1 ../guard/probe.mjs ../native/workspace.test.mjs ../guard/change.mjs
```

The last test drives native chat, SQLite, Fleet and the worker protocol. It uses simulated pods and scripted model responses. The TypeScript compiler, project tests, Git operations and session reconnection are real. It checks two explorers, then three on revision, a persistent separate Sol, reviewer dissent, a correction with fresh tests and review, revoked access, explicit local keep, untouched dirty and untracked files and zero outstanding leases. The independent managed checks cover duplicate dispatch, stale authority, cancellation and correction limits. The workspace and guard tests exercise model changes, missing readiness and stale responses.

## Scope and controls

- Only the public eight-file import-audit sample qualifies. The worker image carries TypeScript 5.9.3, Node types and undici-types from the locked install. The input fixture exceeds 8 KiB. Counting type-only declarations reproduces 321 instead of 1. Baseline typecheck and build must pass and the original test must fail.
- The build inventory comes from committed Git content. The smaller investigation view can omit the lockfile or oversized files. Missing build inputs stop execution. The inventory supports up to 2,048 regular UTF-8 files, 1 MiB each and 8 MiB total. The controller additionally requires the exact sample tree. Changes are limited to TypeScript under src and regression tests under test. Existing regressions must remain. Package and compiler settings are fixed.
- A signed turn binds the workspace, session, message, selected primary, effort, readiness generation and base. The controller challenges the active session around delegated operations. Sol receives reports first. The primary chooses explorer count, developer, verification order and decision. A correction may reuse the developer twice. Each changed digest needs a new tester and reviewer. The ceiling is three developer sessions and nine attempts. Expired or interrupted work requires reconciliation.
- The shared quota is 20 GB. Developer sessions use 4 GB and other pods use 2 GB. Only the disposable tester runs the fixed compiler and test commands. Exploration uses four or six Flash calls. Each subsequent attempt allows one developer and one reviewer call, up to 18 additional calls per work item. The primary and Sol use subscription routes. No provider send is automatically retried after uncertainty.
- A keep needs a new explicit user request in the same session, selection, base and generation and a fresh controller approval. A temporary Git index creates a new local ref with no checkout or publication. Reconnect within the active generation. After a reload or restart start fresh.

## Supervised rollout and browser acceptance

1. Follow the [drain, refresh and guard procedure](../guard/README.md) around the separate human-reviewed GitOps rollout. Preserve the server pin. Check image IDs, PVC identities, idle quota and existing liabilities. Repeat the disposable guard matrix. Keep both admissions suspended on failure.
2. For an approved validation window, generate the private operator script with `node opencode/native/operator.mjs project <merged-main-sha>`. Review and run it on the existing private admin connection. It verifies the release, prepares or verifies the sample, forces reload, checks fresh setup and allows that commit for one hour. Admission remains suspended. Recheck idle and restore the prior supervised worker setting with inference paused. Never clear a stronger stop. No per-task registration is needed.
3. In the native picker open `/home/opencode/investigations/import-audit`. Choose Coordinator, an enabled subscription primary and effort. Try “Fix it.” and verify clarification without delegation. Ask “Please fix runtime import counting so type-only declarations are ignored. Use two independent explorers.” Check the baseline, pod identities, Sol session, developer patch, passing typecheck, build, tests, independent review, digest, diff, limitations and PR draft.
4. Ask “Revise the candidate to exclude inline type-only imports, preserving mixed imports. Use three explorers and review first.” Verify the new staffing and fresh checks against a different digest. Reconnect to this session. Ask “Keep it on a separate local branch.” Compare the branch with the checked diff and verify unchanged HEAD, index, dirty and untracked files. Never push generated work.
5. During supervised negative runs check cancellation, duplicate submissions, selection changes, readiness loss, stale results and cleanup. Use `status` with the merged SHA for receipts. Reconcile provider liability and verify no remaining pods, leases, open tasks or queued sends before another run. Use disposable state for fault injection. Record actual hosted evidence separately.

## Close the window and roll back

Drain when idle, then run the reviewed `disable` operator script with the current main SHA while suspended. Verify empty development access. Keep the Git repository, branches, session history, PVCs and accounting. Recheck before restoring supervised read-only service.

- **Workspace** Restore the previous loader and profile from the new release backups, reload and verify fresh setup on the existing projects. For the feedback repair the prior release is `7d2735afa13d9fda`. Keep development disabled on that release.
- **Controller** For the explorer repair, restore the PR 40 managed digest `261e83400fb4` for controller, sender, workers and admission policy together through GitOps. To revert the label repair too, restore the PR 38 managed digest and its matching allowlist. Keep development disabled. To roll back the whole 4C.1 deployment, restore the PR 36 managed digest and its matching workspace release. Preserve SQLite and reconcile outstanding sends.
- **Server** This phase keeps the guarded server. If enforcement itself must be reverted, keep development disabled and follow the [separate server rollback](../guard/README.md). Stock 2.6.1 permits unverified text.
