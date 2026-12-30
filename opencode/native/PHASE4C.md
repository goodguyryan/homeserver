# Native Git changes · offline development checkpoint

Hosted development remains disabled. Complete the [server and workspace deployment gate](../guard/README.md) before any hosted development. Keep the existing read-only workspace on its reviewed release. Do not install this checkout as a workspace release.

## What to reproduce

Use an LF checkout with Node 22, Git and the locked dependencies. From `opencode/managed` run the following in an isolated, non-sensitive checkout.

```sh
npm ci --ignore-scripts
npm run regression
node --test ../native/*.test.mjs
node --test dist/buildTree.test.js dist/nativeChange.test.js
```

Set `OPENCODE_TEST_BINARY` to the absolute path of the guarded 2.6.1 executable. Run `node --test ../native/workspace.test.mjs`. With the scripted loopback fixture only, “Fix it.” requests clarification before any provider dispatch. “Please fix the ticket fee calculation for zero tickets.” starts three explorations under Sol as primary. Earlier turns use two. The native client, Fleet, SQLite, per-session worker protocol and separate Sol evidence session run against simulated pods and scripted inference. This test stops at exploration and checks that no working file was changed. The stock workspace still refuses edits.

For the browser guard matrix use the disposable Guard check session and steps in the [guard guide](../guard/README.md). Do not modify the hosted loader for a negative test.

## Offline Git and controller checks

- The import-audit fixture is committed from scratch in a disposable Git repository. It uses TypeScript 5.9.3, Node types and undici-types from the locked test installation. The fixture counts 321 imports instead of one. The first proposal moves counting into a nested module, deletes the legacy implementation and updates the export. The revision handles inline type-only imports and adds a mixed import check.
- The build inventory comes from the Git tree. The model view excludes the lockfile and can omit oversized inputs. The full tree preserves them or fails before execution. This initial scope supports at most 2,048 regular UTF-8 files, 1 MiB each, 8 MiB total. Unsupported paths, executable modes, symlinks, secret-like contents, missing required files and conflicting edits stop the task. Dependency and compiler configuration edits are out of scope.
- Both revisions run typecheck, build and tests in fresh disposable directories. The second also exercises separate scripted tester and reviewer identities, evidence checks, Sol feedback, a primary decision, reopening the controller state, a Git-applicable diff and a draft. No model authored these fixture edits. The reviewer uses assertions on the regression, build inputs and implementation. This is separate from the chat test.
- The store binds a turn to the workspace, session, primary, effort, generation, project and Git revision. Duplicate attempts return the existing ID. The tests cover mismatched reports, cancellation, stale turns, disagreements, correction limits and separate Sol identity. The adapter delivering authenticated events to this state machine remains to be built.
- A later explicit “Keep it on a separate local branch candidate-runtime” in the fixture creates a fresh ref using a temporary Git index. HEAD and the working files stay in place. A question, revoked approval, conflicting branch, stale base or mismatched digest fails. No remote operation is involved.

## Remaining hosted acceptance

After the guard gate, connect signed primary decisions and fresh challenges to the existing controller and provider queue. Run developer, tester and reviewer in separate disposable pods with a pinned dependency cache. Preserve the 2 GB and 4 GB profiles, shared 20 GB quota, pause controls and accounting. The offline checks do not authorize any live send. Reconcile uncertain sends without retrying.

Use a non-sensitive hosted import-audit checkout. In Coordinator choose the primary and effort. Ask “Please fix runtime import counting so type-only declarations are ignored.” Check the baseline, independent explorer identities, separate Sol session, author, candidate digest, test receipts, review and diff. Ask “Revise it to exclude inline type-only specifiers, preserving mixed imports.” Reconnect and verify a different digest with fresh checks. Ask to keep the revised change locally. Compare the new branch to the reviewed diff and verify unchanged dirty and untracked files. Repeat with different staffing and exercise cancellation, readiness loss, stale replies and cleanup. These are pending acceptance steps.

Rollback of this offline branch only requires leaving it undeployed. For the separate server, workspace and controller rollback procedures see the [guard guide](../guard/README.md).
