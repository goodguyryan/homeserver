# Phase 2 managed development

Run the opt-in workflow in a private OpenCode 2.6.1 terminal with local scripted
providers. It produces a Git patch and draft for human review. Your regular
server, UI preferences and Phase 1 delegated profile stay unchanged.

## Quick start

Tested on Windows x64 with Node 22.15, Git 2.50.1 and npm 11.3. Run in
`opencode/managed`. Installation needs registry access. SQLite can print
an experimental warning on Node 22. No account credentials are needed.

```powershell
npm ci --ignore-scripts --no-audit --no-fund
npm run demo
```

The demo changes both ports to 8200 in a generated repository. Try
`npm run demo -- "Set config port to 8123"` for a one-line change.

## Use another approved local Git repository

Use only a disposable, non-sensitive local project. Approve the repository root
and each path explicitly. The following example assumes a committed
`greet.mjs` file containing exactly one occurrence of `Hello`.

```powershell
$sample = 'D:\scratch\greeting'
npm run managed -- "$sample" greet.mjs
```

In the new OpenCode terminal, keep Astra selected and set your preferred
reasoning effort before sending the request. This private root starts at high.
Paste one message.

```text
Manage {"edits":[{"file":"greet.mjs","find":"Hello","replace":"Welcome"}]}
```

You will see the controller's structured turns. Wait for the candidate
digest and human review notice, then exit with `/exit`. The launcher prints
the output directory. Use a fresh terminal session for another change.
Only a completed user request starting with `Manage ` in that dedicated
session can trigger work. Other chat gets an offline acknowledgment.
Use the ordinary server for regular conversation.

For a noninteractive run the same adapter accepts piped input through the
pinned OpenCode CLI.

```powershell
'Manage {"edits":[{"file":"greet.mjs","find":"Hello","replace":"Welcome"}]}' | npm run request -- "$sample" greet.mjs
```

- Supply one to three tracked file paths relative to the root, separated by
  spaces on the command line. Use forward slashes. Include one edit per
  approved file in the JSON array. Each literal search must match once.
  The whole request is limited to 3072 UTF-8 bytes.
- The controller imports only those regular, non-executable UTF-8 files
  from HEAD, up to 16 KiB each. It ignores uncommitted changes. Path names
  are restricted to simple components. Hidden files, symlinks, submodules,
  personal instructions and common credential filenames are excluded.
  Filename checks cannot identify every secret. Approve the content first.
- Each developer receives an independent Git copy of the approved snapshot.
  Exact replacements are checked against the approved request. The tester
  checks the resulting text, parses JSON and runs Node syntax checks for
  JavaScript. It treats .cjs as CommonJS and .js and .mjs as modules.
  Repository scripts and arbitrary commands cannot run. Other file types
  receive text checks only. Run project-specific tests separately before
  any human merge.
- Inspect `out/<sha256>/candidate.diff` and `PR.md`. The digest binds the
  source revision, diff and resulting contents. Export runs
  `git apply --check` on the original disposable snapshot. No source checkout,
  index, branch or remote is changed. Nothing publishes or merges.

**Rollback** is to exit the private terminal and stop using the launcher.
Remove only disposable homes and candidate outputs you no longer need.
The CLI and demo share simulated spend in `out/offline-fen.db`. Keep that
file to retain exposure across runs. No GitOps rollback is needed.

## Verification and evidence

```powershell
npm run build
npm run check
npm run lint
npm test
```

Strict TypeScript and Prettier check compilation and formatting. Keep the
checkout layout intact. The harness reads the existing Phase 1 ConfigMap
and uses the installed 2.6.1 client declarations and CLI platform binary.

| Layer | Evidence and boundary |
| --- | --- |
| OpenCode | Real isolated process, separate locations, native read tools for the port fixture, synthetic child reports, stored history, compaction and manual reasoning variant. Managed workers are separate root sessions with no shell or native delegation. Imported file contents go to the corresponding explorer as data with native tools denied. |
| Controller | Validates assistant identity, exact Astra decision, session, message, task, ownership, base and candidate. Sol receives original reports. Only validated briefs travel upstream. The port brief is capped at 256 bytes and the repository citation list at 768. Direct mail is bounded to 512 bytes and cannot launch inference. |
| Gates | Two or three explorers, delegated implementation, independent test and review, then Astra approval. Changed snapshots invalidate verdicts. Three developer sessions, three attempts each and nine attempts overall include parallel work. Parallel lanes can exhaust slots earlier. Direct Astra implementation requires nine failures and fresh checks. Pro is disabled. |
| Simulation | Local scripts generate decisions, proposals, feedback and judgments. Instructions guide roles. No autonomous reasoning quality, account entitlements, live billing or deployment is demonstrated. |
| Accounting | The authenticated loopback endpoint checks route and model, reserves before each scripted call and settles confirmed charges. The simulation uses UTC and 10,000 fen monthly. Flash reserves two fen and settles one. Subscription simulation has a separate zero-fen route. Unresolved holds carry over. Tests use independent ledgers. |

The trusted local operator and controller own the home and SQLite state.
`Control.original("explorer0", "explore/0")` retrieves one scoped report.
Recovery tests cover a coordinator exit after dispatch against the same server
and accepted-task replay after restarting a local server with the same home.
The launchers create fresh homes. They do not automatically recover a crashed
interactive session. Missing deliveries, uncertain launches, interrupted local
tests and unresolved charges require inspection. A cancel request fences
further transitions without assuming zero cost.

## Live lock

Only loopback providers with disposable keys are configured. The environment
is allowlisted with nonlocal proxies pointing at a closed port. This is a
shared OS identity without a network namespace. Do not attach real credentials,
untrusted projects or an existing server. There is no live adapter.

Before live use, verify ChatGPT subscription routing and entitlements,
the provider accounting timezone, authoritative CNY settlement and coverage
of all shared spend. The session client cannot reserve before every internal
retry, helper or compaction. Require a compulsory gateway with no bypass
and bounded liability or an equivalent verified provider cap. Hostile code
requires independent process isolation. See [the milestone record](../PHASE2.md).
