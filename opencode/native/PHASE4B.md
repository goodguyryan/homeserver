# Phase 4B · Native read-only investigations

**Checkpoint, 29 December 2026.** PR #33 is live. Argo reported `28854dfe6a42bbb8a8e9f2c19b6370f59d6b86b5 Synced Healthy`. The running controller, sender and configured worker image match [the build](https://github.com/goodguyryan/homeserver/actions/runs/52468630159) at `sha256:51577cc5ff711a92195405afb5588adfab17e50957b286fc2efce516cc53718b`. The operator refreshed only the trusted workspace on the OpenCode PVC. Both projects reported release `aac96a88e84bf0eb` ready. The [4A sample](HANDOFF.md) remains separate. Stop here before 4C.

## Try it

In the usual native project picker, choose `/home/opencode/investigations/retry` or `/home/opencode/investigations/ms`. Use Coordinator and an enabled OpenAI subscription model. Ask “How is the first delay calculated?” or “How does this library reject invalid input?” Then ask for a simpler explanation. New investigations spend two Flash calls per pod, with two or three pods. Explanations from checked evidence and ordinary chat need no workers.

## Hosted browser evidence

The two test checkouts are public MIT npm sources with local numeric changes committed before asking. No values were supplied in the prompts. The table uses prefixes of the task, Git commit, SHA-256 content digest, separate Sol session and Kubernetes UIDs. All primary turns used Medium effort. The audit records the selected primary before and after each synthesis. No Astra send appeared on a Sol turn.

| Project and task | Primary | Commit / digest | Sol session | Pod UIDs | Browser observation |
| --- | --- | --- | --- | --- | --- |
| retry eda9d3c1 | Astra 6.3 | 082be406 / 1a3f9b52 | d3dcd3cf | 1021525b, 3a6cdad1 | Ten retries and overrides. Some defaults remained unverified. |
| retry c3991175 | Astra 6.3 | 082be406 / 1a3f9b52 | d3dcd3cf | 50bfd1b9, 9e8f0e17 | 1,305 and 2,610 ms, scheduling and termination across two modules |
| retry be083717 | Sol 6.2 | 420369dc / 3067e288 | d3dcad13 | bff2fe79, eea5b9aa | 11,774 and 23,548 ms after the commit and native model switch |
| ms e9170d54 | Sol 6.2 | 7f96c4f8 / c622fbcc | d3dc9526 | cdd210db, 3c6c2e35 | 599 passes the length gate, 600 returns undefined |
| ms a37378eb | Sol 6.2 | 7f96c4f8 / c622fbcc | d3dc9526 | b661962c, ed87d530 | Short negative rounding verified. Long-form helper unresolved. |

The first chat went through investigation, reload, “Can you explain that in simpler terms?”, “Thanks, that makes sense”, then a different investigation. Exactly two launches. The operator changed only the disposable retry default. The same chat then switched primary and used the new revision. A direct edit was refused before dispatch. The first four results used release `70d43275fb6d9d0a`. After the refresh, ms reused its brief for a summary and the same Sol session for a new investigation. Five released tasks, ten distinct 2 GB pods, twenty accounted replies. Final allocation and quota usage were zero of 20 GB.

Three earlier trials released no answer. An oversized report, a Sol citation outside the worker references and malformed Flash JSON were blocked. Ten additional replies were observed and one send remains uncertain. No automatic retries. All leases released. The signed question now specifies report limits and Sol selects checked IDs from each report. Citation membership is enforced. Coverage, semantic support and conflict resolution still depend on the models.

## Reproduce and resume

- From `opencode/managed`, run `npm.cmd run regression` and `node --test ../native/*.test.mjs`. Offline checks use 2.6.1, scripted providers, real SQLite and simulated pods. They exercise tool rejection, cancellation through reconciliation, model change during the held answer, compaction, replay, restart, pause and stop. The second protocol is loopback Chat Completions only. Live cross-provider use is unverified. No paid OpenAI route.
- From the repo root, `node opencode/native/replay.mjs opencode/.private/4b-demo.log opencode/.private/4b-cite.log opencode/.private/4b-final.log` cross-checks private observations without sending prompts. Keep logs private. Browser text was checked separately.
- After human merge, verify the new main with `node opencode/native/operator.mjs status <full-SHA>`. This prints a script to review and run over the existing private SSH connection to `user@k8-cp1` with strict host checking and no forwarding. No image or manifest change is needed. Do not repeat `demo` or `revise`. For a new installation use `install` once. Use `refresh` only on a drained workspace. Verify readiness for the selected project. Keep ordinary projects outside this root.

## Limits and rollback

Only operator-vetted, non-sensitive Git roots directly under the trusted directory are in scope. Use committed regular text files within 512 files and 288 KiB serialized. Dirty changes are omitted. Secret filtering is heuristic. Search context is bounded. Host state, native synthesis history and the controller database contain sensitive evidence. Trust the server account and workspace software.

Intent is heuristic and unknown requests can launch work. Native history stays visible. Project reasoning uses scoped evidence, titles use prompt text, conversation streams, and plans and final investigations buffer for checks. The question tool is available in chat. General skills and other tools remain disabled to prevent direct access or nested delegation. Compaction is limited to the active primary without tools.

**Readiness gap.** With the plugin physically absent, real 2.6.1 accepted a scripted `UNVERIFIED` answer despite the permissions. A missing investigation or receipt is a failure. Add a required plugin ID to native location policy and reject before dispatch if setup failed. Until then, keep use supervised and read-only.

**Rollback.** Pause or emergency-stop, drain sends and leases and preserve PVCs and accounting. Restore the loader and profile from the release’s `.previous` files under `~/.native-investigations`, reload and verify readiness. To retire the workspace, disable its row with `UPDATE native_workspace SET enabled=0 WHERE id=?` and retire its configuration. A controller rollback to `42911b63…` requires a separately reviewed GitOps revert.
