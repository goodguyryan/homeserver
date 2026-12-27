// Offline, operator-side preparation. Only the selected Git blobs reach the
// private bundle. No working tree checkout, repository scripts or network.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import { prepare, synthetic, type Case } from "./candidate.js";
import { describe, validateProfile } from "./profiles.js";

const [dest, mode, ...args] = process.argv.slice(2);
try {
  assert(dest && mode);
  const bundle = () => {
    if (mode === "synthetic") {
      assert(
        args.length === 1 && ["bug", "trivial", "multi"].includes(args[0]),
      );
      return synthetic(tmpdir(), args[0] as Case).profile;
    }
    assert(mode === "git" && [5, 6].includes(args.length));
    const [repo, directory, base, test, ...files] = args;
    return prepare(repo, resolve(directory), base, files, test);
  };
  const profile = validateProfile(bundle());
  assert(dest.endsWith(".json"));
  writeFileSync(dest, JSON.stringify(profile) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  console.log(JSON.stringify(describe(profile)));
} catch {
  console.error(
    "Cannot prepare project. Use a new private .json file and a supported pinned scope.",
  );
  process.exitCode = 1;
}
