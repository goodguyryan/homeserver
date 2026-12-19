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
  "ghcr.io/goodguyryan/homeserver-opencode@sha256:ee52a0c0bb6e3a6d402cc9abe624e01aac121a8d8122337e70dde3016fdbc9ab";
const read = (file) =>
  readFileSync(new URL(file, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const existing = read("../../k8s/apps/opencode.yml");
const path = "          - path: /\n            pathType: Prefix";
assert(
  existing.split(path).length === 2 &&
    existing.includes("ingressClassName: tailscale"),
);
assert(!existing.includes("path: /managed"));
const route = `          - path: /managed/
            pathType: Prefix
            backend:
              service:
                name: scripted-controller
                port:
                  number: 80
`;
const root = fileURLToPath(new URL("../managed/out/", import.meta.url));
mkdirSync(root, { recursive: true });
const out = mkdtempSync(join(root, "render-"));
for (const name of ["apps", "namespaces"]) mkdirSync(join(out, name));
for (const [file, contents] of Object.entries({
  "apps/opencode.yml": existing.replace(path, route + path),
  "namespaces/opencode-workers.yml": read("namespace.yaml"),
  "apps/opencode-managed.yml":
    ["workers", "admission", "controller"]
      .map((name) => read(name + ".yaml").trim())
      .join("\n---\n") + "\n",
})) {
  const rendered = contents
    .replaceAll("MANAGED_IMAGE", image)
    .replaceAll("API_SERVICE_CIDR", service + "/32")
    .replaceAll("API_ENDPOINT_CIDR", endpoint + "/32");
  assert(!/MANAGED_IMAGE|API_\w+_CIDR/.test(rendered));
  writeFileSync(join(out, file), rendered, { flag: "wx" });
}
console.log(out);
