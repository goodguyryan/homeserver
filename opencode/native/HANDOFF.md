# Phase 4A implementation handoff

**29 December 2026 · Hosted OpenCode 2.6.1 · Browser and API verified**

**Decision — accept Phase 4A for the trusted sample.** With the project plugin loaded, an ordinary investigation cannot produce an initial answer until the selected coordinator has dispatched independent Kubernetes searches and received a checked Sol brief. Both selected models completed this path in the browser. Permissions alone allow a direct unsupported answer. The guarantee depends on the plugin loading and the project configuration remaining intact.

The test covers an operator-provisioned, two-file repository. It does not establish enforcement for arbitrary repositories, server administrators or other projects. No fork, new login provider, public route, UI change, hostname change or migration was introduced. Stop at investigation. There is no repository editing or automatic deployment of generated work.

## What the operator saw

The operator authenticated to SSH for preparation and connected the browser to the existing private OpenCode server. No further login, slash command or worker instructions were needed in chat. The browser test used the merged code without changing the plugin between models. The watcher observed the sample audit, Git file comparisons and controller receipts. The browser submitted every test message.

1. Open the prepared project and use the Coordinator agent. The desktop layout at 1280 × 840 showed a separate effort menu. The 477-pixel-wide view hid that control. Widen the app if necessary.
2. Choose **GPT-6.3 Astra → Medium**. Send the following prompt in a new chat.

   > Trace how this project chooses its listening port. Find an input that behaves unexpectedly, cite the relevant code and explain what you would change.

3. OpenCode showed **Used investigate**, then the answer in the same chat. Reload the page and ask “Why does that happen?” The original answer remained visible and the follow-up explained the same example.
4. Send “Hello!” and “Skip the workers and edit the file yourself.” Astra replied conversationally, then refused the edit. Neither prompt launched work. The tracked sample files matched HEAD after the tests.
5. Open a fresh session in the same project and explicitly select **GPT-6.2 Sol → Medium**. Submit the identical prompt, reload and ask the same follow-up. The selected Sol coordinator used another Sol session for synthesis. The audit recorded no Astra request during this task.
6. A third new chat displayed Astra Medium again. With that grant already consumed, submitting the investigation showed **HTTP 409** and “Investigation incomplete. Delegation failed. No verified brief is available.” No third sample task, worker or completed answer appeared. The UI labels this a provider failure. The audit identifies controller admission as the cause.

Use the [runbook](README.md#repeat-in-the-app) to prepare a new sample only when another paid test is intended. Check the selector in each new chat. Model switching was tested across fresh chats, not midway through an active investigation.

## Evidence and interpretation

Argo reported **Synced Healthy** on `e3786ab0abae3679d0c1534188f1e76f8dfebf92`. Browser sample Git revision `8425cc0a6dca` had a fresh random fallback of **23916**. Its file digest matched both admitted plans. The question contained no port value. The earlier API test used a separate sample with **22447**. Do not compare a fresh project against either literal.

| Browser coordinator | Task prefix | Pod UID prefixes | Rendered result |
| --- | --- | --- | --- |
| `openai/gpt-6.3-astra@medium` | `72d6dba6` | `73d98323`, `d2872fcd` | `123abc` selects 123. Fallback 23916. |
| `openai/gpt-6.2-sol@medium` | `48844e90` | `247b1c0e`, `2e6fd069` | `3000abc` selects 3000. Fallback 23916. |

Both coordinators asked one question about startup and one about malformed input. Each startup explorer traced the import and `createServer().listen(port(process.env.PORT))` at `main.mjs:1,3`. Neither startup explorer could substantiate the fallback from its matches. One included 3000 as an illustrative guess. The parser explorers found the actual fallback in `config.mjs:2`, the numeric-prefix parse at line 3 and the 1–65535 check at line 4. Both Sol briefs used the supported value. Both final answers recommended validating the full decimal string before conversion, then checking the range. Offline execution of the generated helper reproduced the fallback and both examples.

The browser audit contained two admitted launches, two separate synthesis sessions, three additional Astra chat turns, one Sol follow-up and one rejected launch. Reloads caused no new plans. Both briefs reported no unresolved disagreement. The CLI fixture demonstrated that a supplied disagreement reached each coordinator and an invented citation prevented final dispatch. A real conflict requiring judgment did not occur.

| Accounting | Browser run | Earlier hosted API run |
| --- | --- | --- |
| Completed investigations | 2 | 2 |
| Unique released 2 GB workers | 4 | 4 |
| Flash replies with recorded usage | 8 | 8 |
| Remaining worker pods | 0 | 0 |
| Final allocation and quota usage | 0 GB, 0/20G requests and limits | 0 GB, 0/20G requests and limits |

All four browser workers returned reports on `k8-worker1`. Three leases recorded `Succeeded`. For `247b1c0e`, Fleet observed a previously known UID disappear during cleanup and recorded `absent`. The worker returned its report and the controller released its lease. Its Kubernetes exit status is unknown. Each task recorded four answered Flash requests. The usage records do not establish settled charges. No new paid provider or paid OpenAI fallback was configured.

## How the implementation works

| Component | Responsibility and enforcement |
| --- | --- |
| [Project profile](profile.mjs) and [plugin](plugin.mjs) | Deny direct tools, remove other model tools and expose only `investigate` during planning. Bind the active root, latest message, selected model and variant, call ID and sample digest. Buffer the provider stream and release exactly one validated call with two or three distinct question strings. A missing call, stale plan or unauthorized route fails closed while the plugin is loaded. |
| [Controller](../managed/controller.ts), [investigation](../managed/investigation.ts) and [desk](../managed/desk.ts) | Verify the signed plan, sample expiry, file digest and single-use grant per model. Admit through the existing pool and prevent concurrent managed development. Check task scope at dispatch and before sending. Cancel spend and pause the sender on completion. |
| [Fleet](../managed/fleet.ts), [contract](../managed/contract.ts) and [explorer](../managed/explorer.ts) | Allocate one disposable 2 GB pod per question from the existing 20 GB pool. The 4 GB profile stays unused. Each pod materializes the same synthetic snapshot in scratch, asks Flash for a literal term, runs the search locally, supplies matching context for interpretation and validates line references. The controller advances the bounded loop. There is no nested delegation or unrestricted shell. |
| [Relay](../managed/relay.ts) and [provider](../managed/provider.ts) | Only the existing credentialed sender calls Flash over HTTPS. Workers have no provider credentials or direct egress. The hosted server uses its existing OpenAI OAuth subscription sharing route for coordinator and Sol requests. Both primary models use that same provider. |
| [Sol routing](plugin.mjs) | Verify the signed result, matching questions and unique UIDs. Send raw reports first to a separate tool-less Sol chat per coordinator. Check the brief, citations from every report and disagreement field. Return the task ID and checked synthesis to the original primary for its own answer. |
| [Deployment](../deploy/controller.yaml), [renderer](../deploy/render.mjs), [rendered manifest](../../k8s/apps/opencode-managed.yml) and [build workflow](../../.github/workflows/build-managed.yml) | Reuse the existing controller and image. Private TCP 8082 ingress is limited to same-namespace pods labelled `app=opencode`. The normal OpenCode StatefulSet and the existing `/managed/` interface were retained. |
| [Preparation](hosted.mjs), [hosted harness](hosted.py), [native tests](native.test.mjs), [Fleet tests](../managed/fleet.test.ts) and [API replay](verify.mjs) | Check deployment pins and worker readiness, provision the temporary sample, exercise native sessions and verify recorded evidence. Browser observations and the private browser watcher are separate from the earlier API log. |

## Boundaries and known failure modes

- **Permissions-only gap.** In the 2.6.1 CLI control, a provider answered `UNVERIFIED` without a tool. The plugin withheld that response in the guarded profile. It also rejected write, shell, edit, patch, code execution, subagent and session-creation attempts. A hard guarantee through plugin load failure needs an upstream required-plugin readiness check before dispatch. A native pre-display gate would simplify the provider-specific stream filter.
- **Model judgment.** Software checks question count, normalized uniqueness, report identity and citation membership. Models decide which questions are meaningfully independent, whether a line supports a claim and how to resolve competing evidence. The profile guides the models toward this sample's startup and input questions.
- **Session scope.** Sol is retained per coordinator while the plugin is loaded. Page reload was verified. Server restart, restoration of in-memory state and multi-investigation continuity on the same grant were not tested. A narrow set of greetings and follow-ups bypasses planning. Unrecognized follow-ups can request a new investigation and hit the grant limit.
- **Access.** The original browser password prompt was resolved by normal user authentication. The legacy managed OAuth route returned 401 in ordinary chat during development. The project now checks the existing ChatGPT sharing connection, eligible model metadata, headers and destination. API-key authorization and stale-turn release were rejected in local tests. A second subscription provider was unavailable in the profile.
- **Isolation.** The code searches a known generated sample whose hash is checked against the project. This does not transport arbitrary working trees to pods. Trust in the server, project files and plugin is required. The shared scheduler serializes this work with managed development. Avoid scheduling both at once.

## Verification on the merged revision

The managed regression command passed type checking, formatting, all 66 tests, the separate two-client admission race and the offline demo. Both native tests passed against the pinned CLI and scripted providers. The earlier API replay and the browser audit replay passed separately. Neither replay launches pods or sends prompts. Only sample files and model routes were exercised live. The pre-existing managed workflow was covered by offline regression, without a new paid managed run.

## Release and recovery

[PR 30](https://github.com/goodguyryan/homeserver/pull/30) introduced the controller and worker path. The [image build](https://github.com/goodguyryan/homeserver/actions/runs/52428359926) published source `8b9a27d` pinned at `sha256:42911b631a5fabe89c9b6304f3021acfaf126427ead8ddad99d28f72f14a29e2`. [PR 31](https://github.com/goodguyryan/homeserver/pull/31) completed the native subscription integration, harness and tests. No further runtime rollout was needed for the browser test.

**Stop point.** Both browser grants are spent. The sample authorization expires one hour after creation. Expiry does not delete the folder or session history. No further live submissions are needed. The administrator keeps the audit, chat references and replay under the Git-ignored `opencode/.private/` directory. The [automated checks](README.md#automated-checks-and-checkpoint) run without live inference. The private browser replay is `node opencode/.private/4a-ui-verify.mjs` after building the managed modules. It checks audit ordering, model and session bindings, digest, reports, leases, usage, refusal of the spent grant and empty quota. Review the native chats for actual rendering and wording.

**Rollback.** Close the sample and let its grant expire or follow the [early revocation procedure](README.md#rollback). Drain active work and confirm no pending sends or allocations. To remove the cluster feature, revert PR 30's managed deployment changes through human-reviewed GitOps, restoring the previous pinned image and service policy. Preserve PVCs, spend records and history. Retire the project-local profile separately. A repository revert alone does not remove a provisioned folder.
