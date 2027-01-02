# Native development

Use an enrolled repository directly under the existing investigations workspace. Choose Coordinator, your subscription model and an available effort. Ask for a specific change in the ordinary composer, for example “Add support for weeks and include regression tests.” Follow the investigation and change calls in history. The primary chooses two or three explorer assignments, role sizes and verification order. A separate Sol session consolidates evidence before the primary receives it. The controller requires fresh verdicts for each attempt.

- Ask “Revise the candidate to cover negative values too.” in the same session.
- Inspect the candidate digest, files, diff and checks. Ask “Keep it on a separate local branch.” only when satisfied. No checkout or push occurs.
- In a fresh session use “Start from candidate-0123456789ab, add tests for zero.” Substitute the branch from the keep receipt. The branch stays selected in that session until “Start from HEAD, …” or a different candidate. Changes in the working directory and index are excluded.
- Use native Stop to cancel. A browser reconnect can reuse the same session. A server restart, changed model, reload, changed base or re-enrollment invalidates earlier acceptance for keeping. Start a fresh task after verifying the interrupted request has stopped. Never replay an uncertain send.

## Project access

An operator explicitly enrolls each trusted Git root once. The workspace record under the private access directory binds the project name, Git directory device and inode, workspace ID and a new enrollment ID. The controller checks the same enrollment on each signed turn and worker grant. Replacing the repository or moving storage may require re-enrollment. Prior temporary sample grants do not authorize this path.

Enrollment covers **all eligible committed text in the selected copy and future revisions**. Review the source and exclude credentials, private data and untrusted configuration before enrollment. Filters cannot identify every secret. Source, messages, generated changes and evidence can persist in private workspace history and controller storage. Workers receive committed build inputs. Subscription sessions and Flash may see search excerpts, selected code, changes, diagnostics and user prompts. The developer and reviewer context excludes dependency lockfiles. No worker receives provider credentials or Kubernetes authority.

Only regular 100644 UTF-8 blobs are supported for development, up to 2,048 files, 1 MiB each and 8 MiB total, subject to the encoded transport limit. Unsupported inputs fail closed. Search uses up to 4 MiB of eligible text, excluding individual files over 288 KiB. The interactive developer can request individual files and literal searches, stage exact replacements, run named checks and revise its work. Complete submitted edits must fit 64 KiB. Existing tests are append-only. Manifests, locks and compiler settings are protected. Reviews that exceed the model budget stop. Developer exploration and local checks share the existing 18 Flash calls with review, with up to eight developer calls per attempt. Two corrections per developer, three developer sessions and nine attempts are ceilings. Time, policy or spend limits may stop earlier.

## Operator procedure

Use the existing private administrative connection. Build the merged checkout with Node 22 and locked dependencies. From opencode/managed run `npm ci --ignore-scripts`, `npm run regression` and `node --test ../native/*.test.mjs`. With OPENCODE_TEST_BINARY pointing to the guarded server run `node --test --test-concurrency=1 ../guard/probe.mjs ../guard/change.mjs ../native/workspace.test.mjs`. These are offline checks with simulated inference. Hosted acceptance requires actual browser turns on the installed release.

Before the human merge that changes the watched image pins, follow the [guard rollout procedure](../guard/README.md) to verify idle state and drain against the old main revision. Preserve stronger stops and every liability. After Argo is synced and healthy, verify controller, sender, worker pin, admission and PVC identities. Run the generated refresh and guard scripts with the new merged SHA. The persistent workspace release is separate from the image. Do not restore admission if the installed bytes or fresh setup events differ.

From the repository root generate scripts with `node opencode/native/operator.mjs MODE MERGED_SHA [PRIVATE_CONFIG]`. Review them privately before execution. For enroll or revoke, first suspend and drain. For an existing trusted Git root use an enrollment file like this, with its reviewed commit and appropriate checks.

```json
{
  "project": "example",
  "revision": "0123456789abcdef0123456789abcdef01234567",
  "scope": "eligible committed text and future revisions",
  "recipe": {
    "directory": "library",
    "dependencies": "locked",
    "checks": {
      "build": ["tsc"],
      "tests": ["node", "--test"]
    }
  }
}
```

The recipe runs inside disposable workers only. Use dependencies “none” for a dependency-free runtime, or “locked” for an npm v3 lock backed by the image cache. Additional reviewed public dependency sets can be installed at image build time using [the lock directory](../managed/locks/README.md). No online installation occurs in a worker. A recipe may use Node, tsc or offline npm scripts, with optional typecheck and build stages and a required test command. Select tests compatible with read-only root, bounded scratch and no outgoing sockets. The baseline can be green or red. Acceptance requires every configured check to pass.

For a fresh isolated copy, add a source object with repository (local Git root), paths (explicit committed paths) and optionally strip (shared parent directory to remove). The generator embeds only those committed blobs, including notices. Protect the generated script as source. A new Git repository is created without remotes. Never overwrite a pre-existing destination. Use revoke with a file containing just project to close access. Revocation removes the local marker and controller grant and leaves Git, billing and history intact. After any partial enrollment, keep the service drained, revoke that project and verify both stores before re-enrollment. Confirm the access list, guard and idle state before restoring the previous supervised worker setting with inference paused.

For rollback, drain, revoke development access and restore the previous loader and profile from the release backups. Revert the image pins and matching admission policy together through human-reviewed GitOps. Keep the guarded server, SQLite and PVCs. Check native readiness and reconcile all outstanding operations before restoring service.
