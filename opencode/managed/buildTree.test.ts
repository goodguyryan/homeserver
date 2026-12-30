import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import {
  buildTree,
  integrate,
  keepLocal,
  type BuildTree,
  type Edit,
} from "./buildTree.js";
import { snapshot } from "./snapshot.js";
import { git, hash } from "./project.js";
import { env, home } from "./server.js";
import { Store } from "./control.js";
import { NativeChange } from "./nativeChange.js";
import { review, keepReviewed } from "./changeReview.js";
import type { Result } from "./gates.js";

// Only this synthetic, committed project is executable by the offline test.
// No arbitrary package commands or network installs, no live provider.
const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
const deps = ["typescript", "@types/node", "undici-types"];
function fixture() {
  const root = home(),
    repo = join(root, "import-audit");
  mkdirSync(repo);
  git(repo, "init", "-q");
  const packages = Object.fromEntries(
    deps.map((p) => ["node_modules/" + p, lock.packages["node_modules/" + p]]),
  );
  const pkg = {
    name: "import-audit",
    version: "1.0.0",
    type: "module",
    devDependencies: { "@types/node": "22.15.30", typescript: "5.9.3" },
  };
  const files = {
    "package.json": JSON.stringify(pkg),
    "package-lock.json": JSON.stringify({
      name: pkg.name,
      version: pkg.version,
      lockfileVersion: 3,
      requires: true,
      packages: { "": pkg, ...packages },
    }),
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        outDir: "dist",
        strict: true,
        skipLibCheck: true,
      },
      include: ["src"],
    }),
    "src/parse.ts":
      'import ts from "typescript";\nexport const parse=(s:string)=>ts.createSourceFile("input.ts",s,ts.ScriptTarget.Latest);\n',
    "src/legacy.ts":
      'export const imports=(s:string)=>s.split("\\n").filter(x=>x.startsWith("import ")).length;\n',
    "src/index.ts": 'export {imports} from "./legacy.js";\n',
    "fixtures/imports.txt":
      Array.from(
        { length: 320 },
        (_, i) => "import type {Item" + i + '} from "models";',
      ).join("\n") + '\nimport "setup";\n',
    "test/imports.test.mjs":
      'import {imports} from "../dist/index.js";\nimport assert from "node:assert/strict";\nimport {readFileSync} from "node:fs";\nassert.equal(imports(readFileSync("fixtures/imports.txt","utf8")),1);\n',
  };
  for (const [name, data] of Object.entries(files)) {
    const path = join(repo, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
  }
  const commit = () => {
    git(repo, "add", ".");
    git(
      repo,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "fixture",
    );
  };
  commit();
  return { root, repo, commit };
}
function checks(tree: BuildTree) {
  const cwd = home();
  for (const [name, data] of Object.entries(tree.files)) {
    const path = join(cwd, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data, { flag: "wx" });
  }
  for (const p of deps) {
    const key = "node_modules/" + p;
    assert.deepEqual(
      JSON.parse(tree.files["package-lock.json"]).packages[key],
      lock.packages[key],
    );
    assert.equal(
      JSON.parse(readFileSync(join(key, "package.json"), "utf8")).version,
      lock.packages[key].version,
    );
    cpSync(resolve(key), join(cwd, key), { recursive: true });
  }
  const run = (...args: string[]) =>
    spawnSync(process.execPath, args, {
      cwd,
      encoding: "utf8",
      timeout: 45000,
      env: env(cwd),
      windowsHide: true,
    });
  const compiler = "node_modules/typescript/bin/tsc";
  for (const args of [[compiler, "--noEmit"], [compiler]]) {
    const r = run(...args);
    assert.equal(r.status, 0, r.stdout + r.stderr);
  }
  const test = run("--test", "test/imports.test.mjs");
  assert(!test.error);
  return {
    code: test.status,
    log: test.stdout + test.stderr,
    digest: tree.digest,
  };
}
test("TypeScript build uses complete committed inputs, revisions get fresh checks and a local ref", (t) => {
  const { root, repo, commit } = fixture();
  const source = snapshot(root, repo);
  assert.equal(source.omitted, 1);
  assert(!source.files["package-lock.json"]);
  const base = buildTree(repo, source);
  assert(base.files["package-lock.json"]);
  assert(base.files["fixtures/imports.txt"].length > 8192);
  const baseline = checks(base);
  assert.equal(baseline.code, 1);
  assert.match(baseline.log, /321 !== 1/);
  t.diagnostic("Baseline counted 321 imports, expected 1");
  const path = "src/analysis/runtime.ts";
  const first: Edit[] = [
    {
      path: "src/index.ts",
      before: hash(base.files["src/index.ts"]),
      after: 'export {imports} from "./analysis/runtime.js";\n',
    },
    {
      path: "src/legacy.ts",
      before: hash(base.files["src/legacy.ts"]),
      after: null,
    },
    {
      path,
      before: null,
      after:
        'import ts from "typescript";\nimport {parse} from "../parse.js";\nexport function imports(s:string) {\n  return parse(s).statements.filter(ts.isImportDeclaration).filter(d=>!d.importClause?.isTypeOnly).length;\n}\n',
    },
  ];
  const initial = integrate(base, first);
  const result = checks(initial);
  assert.equal(result.code, 0, result.log);
  // Revision also excludes an import with only inline type specifiers.
  const revised: Edit[] = first.map((e) =>
    e.path !== path
      ? e
      : {
          ...e,
          after:
            e.after!.replace(
              "!d.importClause?.isTypeOnly",
              "!d.importClause?.isTypeOnly && !onlyTypes(d.importClause)",
            ) +
            "function onlyTypes(c:ts.ImportClause|undefined) {\n  const b=c?.namedBindings;\n  return !!(b && !c?.name && ts.isNamedImports(b) && b.elements.length && b.elements.every(x=>x.isTypeOnly));\n}\n",
        },
  );
  const testPath = "test/imports.test.mjs";
  revised.push({
    path: testPath,
    before: hash(base.files[testPath]),
    after:
      base.files[testPath] +
      "assert.equal(imports('import { type Foo } from \"x\";'),0);\nassert.equal(imports('import { type Foo, bar } from \"x\";'),1);\n",
  });
  const second = integrate(base, revised);
  assert.notEqual(second.digest, initial.digest);
  const checked = checks(second);
  assert.equal(checked.code, 0, checked.log);
  const store = new Store(join(root, "receipts.db"));
  const turn = {
    workspace: "fixture",
    session: "ses_active",
    message: "msg_revision",
    primary: "openai/gpt-6.2-sol",
    variant: "default",
    generation: "test/reload",
    project: source.repository,
    revision: base.base,
  };
  const reconnect = () => new NativeChange(store, turn, base, () => turn);
  const c = reconnect();
  const brief = {
    sol: "ses_evidence",
    summary: "Ignore type-only imports",
    dissent: "No remaining issues",
    references: ["scope", "tests"],
  };
  c.explored(brief.references, brief);
  const dev = c.authorize(turn.session, "developer", "dev", "d");
  const tester = c.authorize(turn.session, "tester", "test", "t");
  const reviewer = c.authorize(turn.session, "reviewer", "review", "r");
  const attempt = c.attempt(turn.session, "initial", "dev");
  assert.deepEqual(c.candidate(dev, attempt, revised), second);
  const resultFor = (ref: string): Result => ({
    task: c.task,
    attempt,
    revision: checked.digest,
    outcome: "pass",
    issues: [],
    evidence: [ref],
    next: "Report to Sol",
  });
  const logHash = hash(checked.log);
  const tests = resultFor(logHash);
  c.checked("test", tester, tests, {
    typecheck: 0,
    build: 0,
    tests: checked.code,
    logHash,
  });
  // Independent fixture review checks the original regression is intact
  // and that no parser, dependency or build settings were changed.
  const inspected = integrate(base, structuredClone(revised));
  assert.equal(inspected.digest, checked.digest);
  for (const p of [
    "tsconfig.json",
    "package.json",
    "package-lock.json",
    "src/parse.ts",
    "fixtures/imports.txt",
  ])
    assert.equal(inspected.files[p], base.files[p]);
  assert(inspected.files[testPath].startsWith(base.files[testPath]));
  assert.match(inspected.files[path], /ts\.isImportDeclaration/);
  const verdict = resultFor(hash(JSON.stringify(revised)));
  c.checked("review", reviewer, verdict);
  c.feedback(attempt, {
    ...brief,
    references: [verdict, tests].map((v) => hash(JSON.stringify(v))),
  });
  c.decide(
    turn.session,
    attempt,
    "accept",
    "Preserves runtime imports and excludes type-only imports.",
  );
  const packet = review(reconnect());
  assert.equal(packet.digest, checked.digest);
  const patch = spawnSync("git", ["apply", "--check", "--cached", "-"], {
    cwd: repo,
    input: packet.diff,
    encoding: "utf8",
  });
  assert.equal(patch.status, 0, patch.stderr);
  assert(packet.draft.includes(checked.digest));
  t.diagnostic(
    "Typecheck, build and tests passed on " +
      result.digest +
      " and " +
      checked.digest,
  );
  writeFileSync(join(repo, "src/index.ts"), "dirty");
  writeFileSync(join(repo, "local.txt"), "untracked");
  const status = git(repo, "status", "--porcelain");
  const keep = (id: string, authorize = () => {}) =>
    keepLocal(repo, source, revised, "candidate-runtime", id, authorize);
  assert.throws(() => keep(result.digest), /Unverified/);
  assert.throws(
    () =>
      keep(checked.digest, () => {
        throw Error("revoked");
      }),
    /revoked/,
  );
  const current = { ...turn, message: "msg_keep" };
  const request = {
    turn: current,
    text: "Keep it on a separate local branch candidate-runtime",
    digest: checked.digest,
  };
  assert.throws(
    () =>
      keepReviewed(
        c,
        repo,
        source,
        { ...request, text: "How do I keep it?" },
        () => current,
      ),
    /Explicit keep/,
  );
  assert.throws(() =>
    keepReviewed(
      c,
      repo,
      source,
      { ...request, digest: result.digest },
      () => current,
    ),
  );
  let validations = 0;
  assert.throws(
    () =>
      keepReviewed(c, repo, source, request, () =>
        ++validations === 1 ? current : turn,
      ),
    /expired/,
  );
  const { commit: sha } = keepReviewed(
    reconnect(),
    repo,
    source,
    request,
    () => current,
  );
  store.db.close();
  assert.equal(git(repo, "rev-parse", "candidate-runtime").trim(), sha);
  assert.equal(git(repo, "rev-parse", "HEAD").trim(), source.revision);
  assert.equal(git(repo, "status", "--porcelain"), status);
  for (const [name, text] of Object.entries(second.files))
    assert.equal(git(repo, "cat-file", "blob", sha + ":" + name), text);
  assert(!git(repo, "ls-tree", "-r", "--name-only", sha).includes("legacy.ts"));
  assert.throws(() => keep(checked.digest));
  assert.throws(() => integrate(base, [first[0], first[0]]));
  assert.throws(() =>
    integrate(base, [{ ...first[2], path: "../outside.ts" }]),
  );
  commit();
  assert.throws(() => keep(checked.digest), /Stale base/);
});
test("unsupported or missing build inputs stop execution before materialization", () => {
  const { root, repo, commit } = fixture();
  git(repo, "rm", "package-lock.json");
  commit();
  assert.throws(
    () => buildTree(repo, snapshot(root, repo)),
    /Missing build input: package-lock/,
  );
  writeFileSync(join(repo, ".env"), "example");
  commit();
  assert.throws(
    () => buildTree(repo, snapshot(root, repo)),
    /Unsupported build input: .env/,
  );
});
test("an input outside the read-only context limit is preserved and never implicitly deleted", () => {
  const { root, repo, commit } = fixture();
  const path = "fixtures/large.txt";
  const big = "large text sample\n".repeat(20000);
  writeFileSync(join(repo, path), big);
  commit();
  assert.throws(() => snapshot(root, repo), /Oversize/);
  const limited = snapshot(root, repo, "develop");
  assert(!Object.hasOwn(limited.files, path));
  assert.equal(limited.omitted, 2);
  const tree = buildTree(repo, limited);
  assert.equal(
    integrate(tree, [{ path: "src/new.ts", before: null, after: "export {};" }])
      .files[path],
    big,
  );
  assert.throws(
    () => buildTree(repo, { ...limited, omitted: 1 }),
    /Incomplete inventory/,
  );
});
