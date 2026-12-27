// Render for review only. Do not write to the watched tree or contact a cluster.
import assert from "node:assert/strict";
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const [service, endpoint] = process.argv.slice(2);
for (const address of [service, endpoint]) {
  assert(
    isIPv4(address) && !/^(0|127|169\.254|2[2-5]\d)\./.test(address),
    "Supply the verified Kubernetes Service and API endpoint IPv4 addresses",
  );
}
assert.notEqual(service, endpoint);
const image =
  "ghcr.io/goodguyryan/homeserver-opencode@sha256:51a9acff6640cfd744353781210050cb33be542659a551bc3b948a93ef1ad76f";
const read = (file) =>
  readFileSync(new URL(file, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const ingress =
  "kind: Ingress\nmetadata:\n  name: opencode\n  namespace: opencode\n";
const routed =
  ingress + '  annotations:\n    argocd.argoproj.io/sync-wave: "3"\n';
const path = "          - path: /\n            pathType: Prefix";
const route = `          - path: /managed/
            pathType: Prefix
            backend:
              service:
                name: scripted-controller
                port:
                  number: 80
`;
const existing = read("../../k8s/apps/opencode.yml")
  .replace(routed, ingress)
  .replace(route, "");
assert(
  existing.split(path).length === 2 &&
    existing.includes(ingress + "spec:\n  ingressClassName: tailscale") &&
    !existing.includes("path: /managed"),
);
// Argo cannot enforce sync waves across two independent Applications.
// Protect the namespace from pruning and keep it with its consumers.
function wave(name, number) {
  return read(name + ".yaml")
    .trim()
    .split("\n---\n")
    .map((doc) => {
      const annotation = '    argocd.argoproj.io/sync-wave: "' + number + '"';
      return doc.includes("\n  annotations:\n")
        ? doc.replace(
            "\n  annotations:\n",
            "\n  annotations:\n" + annotation + "\n",
          )
        : doc.replace(
            "\nmetadata:\n",
            "\nmetadata:\n  annotations:\n" + annotation + "\n",
          );
    })
    .join("\n---\n");
}
const root = fileURLToPath(new URL("../managed/out/", import.meta.url));
mkdirSync(root, { recursive: true });
const out = mkdtempSync(join(root, "render-"));
mkdirSync(join(out, "apps"));
for (const [file, contents] of Object.entries({
  "apps/opencode.yml": existing
    .replace(ingress, routed)
    .replace(path, route + path),
  "apps/opencode-managed.yml":
    [
      read("namespace.yaml").trim(),
      wave("workers", 1),
      wave("admission", 1),
      wave("controller", 2),
      wave("provider", 3),
    ].join("\n---\n") + "\n",
})) {
  const rendered = contents
    .replaceAll("MANAGED_IMAGE", image)
    .replaceAll("API_SERVICE_CIDR", service + "/32")
    .replaceAll("API_ENDPOINT_CIDR", endpoint + "/32");
  assert(!/MANAGED_IMAGE|API_\w+_CIDR/.test(rendered));
  writeFileSync(join(out, file), rendered, { flag: "wx" });
}
console.log(out);
