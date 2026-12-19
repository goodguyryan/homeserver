import { writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { git } from "./project.js";
export const greeting =
  'Manage {"edits":[{"file":"greet.mjs","find":"Hello","replace":"Welcome"}]}';
export function fixture(root: string) {
  const repo = join(root, "fixture");
  if (!existsSync(repo)) {
    mkdirSync(repo);
    git(repo, "init", "-q");
    writeFileSync(join(repo, "greet.mjs"), 'export const greet = "Hello";\n');
    git(repo, "add", "greet.mjs");
    git(
      repo,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=offline@example.invalid",
      "commit",
      "-qm",
      "Synthetic greeting",
    );
  }
  return repo;
}
