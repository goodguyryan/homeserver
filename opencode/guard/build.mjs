// Run in a clean, disposable v2.6.1 checkout after frozen dependency install.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const commit = "a16cfc2336b4e7a1f9ce2f0f9b218eb35c22a222";
const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
assert.equal(git("rev-parse", "HEAD"), commit);
assert.equal(git("status", "--porcelain", "--untracked-files=no"), "");
const [stock, bun = "bun"] = process.argv.slice(2);
assert.equal(
  execFileSync(bun, ["--version"], { encoding: "utf8" }).trim(),
  "1.4.4",
);

// Reuse the pinned CLI's unmodified Rune archive (including notices).
// Format is packages/cli/src/app-archive.ts. Never execute the input here.
const bytes = readFileSync(stock);
const marker = bytes.indexOf('"app_bg.wasm":[');
assert(marker > 0);
const start = bytes.lastIndexOf("{", marker);
const body = start + bytes.readUInt32LE(start - 4);
assert(body > marker && body < start + 65536);
const index = JSON.parse(bytes.toString("utf8", start, body));
for (const key of ["index.html", "boot.js", "app.js", "app_bg.wasm"])
  assert(index[key]);
let size = 0;
for (const [offset, length] of Object.values(index)) {
  assert(offset === size && Number.isSafeInteger(length) && length >= 0);
  size += length;
}
assert(body + size <= bytes.length);
const archive = resolve("packages/cli/.guard-web.bin");
writeFileSync(archive, bytes.subarray(start - 4, body + size));
git("apply", "--whitespace=error", here("native.patch"));
copyFileSync(here("required.ts"), "packages/core/src/plugin/required.ts");
execFileSync(
  bun,
  [
    "packages/cli/script/build.ts",
    "--single",
    "--skip-install",
    "--skip-ripgrep",
  ],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      OPENCODE_VERSION: "2.6.1",
      OPENCODE_CHANNEL: "latest",
      OPENCODE_GUARD_WEB: archive,
    },
  },
);
