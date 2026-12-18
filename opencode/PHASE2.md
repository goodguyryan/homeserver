# Phase 2 local record

Working branch ff51b4b contains Phase 1 5bd2017. Local origin/main is older.
Commands run inside opencode/managed. No live actions. All inference is scripted.

- 2.1 — server.ts, routing.ts, runner.ts, route.test.ts, package and TS configs.
  `npm install --ignore-scripts --no-audit --no-fund`, `node_modules/.bin/tsc.cmd`
  and `node --test dist/route.test.js` passed. Real 2.6.1 Windows process and
  client, both native markers detected, separate Sol delivery, zero managed
  Astra markers through manual compaction and follow-up. No entitlement proof.
  Next implement and test durable grants, replay and cancellation.

- 2.2 — control.ts, control.test.ts, script.ts and runner.ts. Build plus
  `node --test dist/control.test.js` passed. SQLite reopen after interrupted
  delivery recovered the same server result. Wrong model, role, duplicate
  and oversized relay rejected. Unknown deliveries stay pending. Next run
  actual Git integration, test and review through the same controller.

- 2.3 — project.ts, gates.ts, workflow.ts, demo.ts and script.ts.
  `node_modules/.bin/tsc.cmd` and `node dist/demo.js` passed. Two files
  changed to 8200, real test and separate review, local draft and diff.
  Git clone helper blocked in Windows sandbox, replaced by independent
  copies of the generated repository. Serialized Astra turns after detecting
  ambiguous concurrent decisions. Next exercise retries and stale approvals.

- 2.4 — flow.test.ts, gates.ts, script.ts and workflow.ts. Real sessions
  passed one-line, parallel, competition, in-place and replacement tests and
  the nine-failure path. `node --test --test-name-pattern=direct dist/flow.test.js`
  rerun after scoping fault injection to delegated attempts. Direct pass
  verified. Pro eligibility is tested separately and dispatch stays disabled.
  Next check budget races and failure holds.

- 2.5 — budget.ts, budget.test.ts, server.ts. `node --test dist/budget.test.js`
  passed 3/3, including a two-thread race with 100 fen remaining, retained
  holds and a real managed task refused by the endpoint. Both 2.4 direct
  reruns passed. Only loopback liability is controlled. Next kill and
  restart the coordinator, then run all checks and both demos.

- 2.6 — restart.test.ts, route.test.ts, flow.test.ts, budget.test.ts,
  control.test.ts, demo.ts, package.json and README.md. `npm test` passed
  14/14 in 96 seconds. Coordinator exit after dispatch recovered one edit
  and one attempt. Clean `npm ci --ignore-scripts --no-audit --no-fund`,
  `npm run build`, `npm run check` and `npm run lint` passed. Windows npm
  escaped a quoted argument in a chained script. Moving compilation into
  predemo fixed it. Final `npm run demo -- "Set config port to 8123"` and
  `npm run demo` produced a one-line and two-file diff respectively,
  each verified by git apply --check on its own generated base. Changes
  stay uncommitted. Stop here. Next owner action is local review using
  [operator instructions](managed/README.md). No live activation.

## Phase 2 closeout

- Entry and repository support — entry.ts, managed.ts, work.ts, repository.ts,
  entry.test.ts and common controller, runner, gate, script and project modules.
  The original suite passed 14/14 before refactoring. Pinned CLI help verified
  the session and server flags. A real 2.6.1 terminal session launched by
  `npm run managed -- "$sample" greet.mjs` accepted one Manage message, displayed
  the approval and emitted a patch changing Hello to Welcome in a disposable
  Git project. The same script worked over `npm run request` after replacing
  an npm flag consumed by PowerShell. Scoped object import, dirty worktree,
  syntax denial, medium effort and post-restart replay passed with
  `node --test dist/entry.test.js`. Only committed, named text files are supported.
- Budget and recovery — server.ts, budget.ts, budget.test.ts, demo.ts.
  Separate authenticated loopback routes and a shared offline ledger passed
  `node --test dist/budget.test.js dist/entry.test.js` (6/6). No paid or live
  adapter. Windows Git rejected Node's device path, so the Git config
  override now uses Git's /dev/null. Next rerun the full suite and verify
  the final outputs.

- Final verification — `npm test` rebuilt with tsc and passed 17/17 in
  101 seconds. `npm run check`, `npm run lint`, `npm run demo` and
  `'Manage {"edits":[{"file":"greet.mjs","find":"Hello","replace":"Welcome"}]}' | npm run request -- "$sample" greet.mjs`
  passed against disposable inputs. Exports passed git apply --check.
  Accepted-task replay on a restarted 2.6.1 process preserved the original
  digest, manual medium effort and exposure without new provider requests.
  This supplements the interrupted coordinator test. No automatic restart
  of the interactive launcher or deployed server was tested.
- Phase 2.1–2.6 closed for the offline scope. See managed/README.md for
  activation and rollback. Live inference remains locked pending provider,
  account, shared spend and isolation evidence. No later-phase work started.
  No commit, deployment or publication. Next owner action is local review.
