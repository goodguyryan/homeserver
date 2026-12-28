import assert from "node:assert/strict";
import type { Store } from "./control.js";
import { hash } from "./project.js";
import { canary, validateTree, type Profile } from "./candidate.js";
import { approved } from "./repository.js";

export type Request = {
  id: string;
  repo: string;
  base: string;
  effort: string;
  objective: string;
  criteria: string;
};
export function scope(r: Request, p: Profile) {
  return hash(
    JSON.stringify([
      r.repo,
      r.base,
      r.effort,
      r.objective,
      r.criteria,
      p.files,
      p.mode ?? "development",
      p.test,
      hash(p.check),
    ]),
  );
}

// Only the local operator can import repository bytes. A browser can save a
// proposed objective but never choose a test command or install files.
export function catalog(db: Store) {
  db.db
    .exec(`CREATE TABLE IF NOT EXISTS project_profiles(repo TEXT,base TEXT,profile TEXT NOT NULL,PRIMARY KEY(repo,base));
    CREATE TABLE IF NOT EXISTS project_drafts(scope TEXT PRIMARY KEY,request TEXT NOT NULL,created INTEGER NOT NULL);`);
}
export function validateProfile(p: Profile) {
  assert.deepEqual(Object.keys(p).sort(), [
    "base",
    "check",
    "files",
    "repo",
    "test",
  ]);
  assert(
    typeof p.repo === "string" &&
      /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}(?:\/[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79})?$/.test(
        p.repo,
      ) &&
      p.repo !== canary().repo,
  );
  assert(typeof p.base === "string" && /^[a-f0-9]{40}$/.test(p.base));
  assert(p.files && typeof p.files === "object" && !Array.isArray(p.files));
  const paths = Object.keys(p.files);
  approved([...paths, p.test]);
  assert(
    p.test.endsWith(".test.mjs") &&
      paths.every((f) => !f.endsWith(".test.mjs")),
  );
  validateTree(p.files, paths);
  validateTree({ [p.test]: p.check }, [p.test]);
  assert(
    Buffer.byteLength(JSON.stringify(p.files)) <= 8192,
    "source too large for one bounded model response",
  );
  return p;
}
export function register(db: Store, p: Profile) {
  validateProfile(p);
  catalog(db);
  db.tx(() => {
    assert(
      db.one(
        "SELECT 1 FROM inference_policy WHERE state IN ('paused','suspended','owner')",
      ),
    );
    const existing = db.one(
      "SELECT profile FROM project_profiles WHERE repo=? AND base=?",
      p.repo,
      p.base,
    );
    if (existing)
      assert.equal(
        existing.profile,
        JSON.stringify(p),
        "revision already scoped",
      );
    else
      db.run(
        "INSERT INTO project_profiles VALUES(?,?,?)",
        p.repo,
        p.base,
        JSON.stringify(p),
      );
  });
  return describe(p);
}
export function describe(p: Profile) {
  return {
    repo: p.repo,
    base: p.base,
    paths: Object.keys(p.files),
    test: p.test,
    snapshot: hash(JSON.stringify(p)),
  };
}
export function registered(db: Store, repo: string, base: string) {
  const row = db.one(
    "SELECT profile FROM project_profiles WHERE repo=? AND base=?",
    repo,
    base,
  );
  assert(row, "unregistered revision");
  const p = validateProfile(JSON.parse(String(row.profile)));
  assert(p.repo === repo && p.base === base);
  return p;
}
export function draft(db: Store, key: string) {
  const row = db.one("SELECT request FROM project_drafts WHERE scope=?", key);
  assert(row, "missing proposal");
  const r: Request = JSON.parse(String(row.request));
  const profile = registered(db, r.repo, r.base);
  assert(scope(r, profile) === key, "profile changed");
  return { request: r, profile };
}

export const projectAttempts = 9;
export const flashCalls = (n: number) => 3 + 3 * n;
export function projectCalls(n: number) {
  assert(Number.isSafeInteger(n) && n >= 1 && n <= 9);
  return 10 + Math.ceil(n / 3) + 7 * n + 2;
}
export function attemptLimit(calls: number) {
  const n = [1, 2, 3, 4, 5, 6, 7, 8, 9].find((i) => projectCalls(i) === calls);
  assert(n, "invalid project limit");
  return n;
}
