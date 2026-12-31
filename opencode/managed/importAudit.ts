import { readFileSync } from "node:fs";
import { join } from "node:path";
// Public, credential-free TypeScript sample. Always install via a fresh Git repository.
export function sampleProject(cache: string) {
  const lock = JSON.parse(
    readFileSync(join(cache, "package-lock.json"), "utf8"),
  );
  const deps = ["typescript", "@types/node", "undici-types"];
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
  return files;
}
