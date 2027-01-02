import assert from "node:assert/strict";
import { request } from "node:https";
import { readFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import { type Assignment, type Receipt, limit } from "./contract.js";
import type { Lease } from "./pool.js";
export const namespace = "opencode-workers";
export function template(l: Lease, image: string) {
  assert(
    [2, 4].includes(l.gb) &&
      /^ghcr\.io\/goodguyryan\/homeserver-opencode@sha256:[a-f0-9]{64}$/.test(
        image,
      ),
  );
  const cpu = process.env.WORKER_CPU ?? "500m",
    disk = process.env.WORKER_DISK ?? "256Mi";
  assert(
    ["250m", "500m", "1"].includes(cpu) &&
      ["128Mi", "256Mi", "512Mi"].includes(disk),
  );
  const resources = { memory: l.gb + "G", cpu, "ephemeral-storage": disk };
  return {
    apiVersion: "v1",
    kind: "Pod",
    metadata: {
      name: l.name,
      namespace,
      labels: {
        app: "scripted-worker",
        role: l.role,
        generation: l.generation,
        // A SHA-256 change task has 64 hex characters. Kubernetes permits
        // 63 per label. Encode all 32 bytes, keeping UUID run labels intact.
        run: /^[0-9a-f]{64}$/.test(l.task)
          ? "sha256." + Buffer.from(l.task, "hex").toString("base64url") + ".v1"
          : l.task,
      },
    },
    spec: {
      serviceAccountName: "scripted-worker",
      automountServiceAccountToken: false,
      enableServiceLinks: false,
      restartPolicy: "Never",
      activeDeadlineSeconds: 300,
      terminationGracePeriodSeconds: 3,
      securityContext: {
        runAsUser: 1000,
        runAsGroup: 1000,
        fsGroup: 1000,
        runAsNonRoot: true,
        seccompProfile: { type: "RuntimeDefault" },
      },
      containers: [
        {
          name: "worker",
          image,
          imagePullPolicy: "IfNotPresent",
          command: ["/isolate", "node", "dist/worker.js"],
          env: [
            {
              name: "POD_UID",
              valueFrom: {
                fieldRef: { apiVersion: "v1", fieldPath: "metadata.uid" },
              },
            },
            { name: "GENERATION", value: l.generation },
            { name: "ROLE", value: l.role },
          ],
          securityContext: {
            readOnlyRootFilesystem: true,
            allowPrivilegeEscalation: false,
            capabilities: { drop: ["ALL"] },
          },
          resources: { requests: resources, limits: resources },
          volumeMounts: [{ name: "scratch", mountPath: "/work" }],
        },
      ],
      volumes: [{ name: "scratch", emptyDir: { sizeLimit: "64Mi" } }],
    },
  };
}
export type Pod = {
  metadata: {
    name: string;
    uid: string;
    labels: Record<string, string>;
    deletionTimestamp?: string;
  };
  spec: Record<string, any>;
  status?: {
    phase?: string;
    podIP?: string;
    containerStatuses?: { imageID: string }[];
  };
};
export function validatePod(l: Lease, p: Pod, image: string) {
  const expected = template(l, image);
  assert(
    p.metadata.name === l.name &&
      p.metadata.uid &&
      (!l.uid || p.metadata.uid === l.uid),
    "wrong pod UID",
  );
  for (const [k, v] of Object.entries(expected.metadata.labels))
    assert.equal(p.metadata.labels[k], v);
  const s = p.spec;
  assert(
    !s.hostNetwork &&
      !s.hostIPC &&
      !s.hostPID &&
      !s.runtimeClassName &&
      !s.initContainers?.length &&
      !s.ephemeralContainers?.length &&
      !s.overhead &&
      !s.resources &&
      s.containers.length === 1,
    "unexpected footprint",
  );
  const { containers, ...spec } = expected.spec;
  for (const [k, v] of Object.entries(spec)) assert.deepEqual(s[k], v, k);
  const c = s.containers[0];
  assert(
    !c.args &&
      !c.envFrom &&
      !c.lifecycle &&
      !c.securityContext.privileged &&
      !c.volumeDevices,
  );
  for (const [k, v] of Object.entries(containers[0]))
    assert.deepEqual(c[k], v, k);
}
export interface Cluster {
  list(): Promise<Pod[]>;
  create(l: Lease): Promise<Pod | void>;
  remove(l: Lease): Promise<void>;
  deliver(p: Pod, a: Assignment): Promise<Receipt>;
}
const sa = "/var/run/secrets/kubernetes.io/serviceaccount/";
export class Kubernetes implements Cluster {
  constructor(readonly image: string) {}
  private async call(
    method: string,
    suffix: string,
    data?: object,
  ): Promise<any> {
    const host = process.env.KUBERNETES_SERVICE_HOST!;
    assert(isIPv4(host));
    return new Promise((resolve, reject) => {
      const encoded = data ? JSON.stringify(data) : undefined;
      const req = request(
        {
          host,
          port: 443,
          path: "/api/v1/namespaces/" + namespace + "/pods" + suffix,
          method,
          agent: false,
          ca: readFileSync(sa + "ca.crt"),
          headers: {
            Authorization: "Bearer " + readFileSync(sa + "token", "utf8"),
            "Content-Type": "application/json",
            ...(encoded
              ? { "Content-Length": Buffer.byteLength(encoded) }
              : {}),
          },
          signal: AbortSignal.timeout(8000),
        },
        (res) => {
          let raw = "";
          res.on("data", (chunk) => {
            raw += chunk;
            if (raw.length > 4 * 1024 * 1024)
              req.destroy(Error("list too large"));
          });
          res.on("error", reject);
          res.on("end", () => {
            if (method === "DELETE" && res.statusCode === 404)
              return resolve(null);
            if (!res.statusCode || res.statusCode >= 300)
              return reject(
                Error("Kubernetes " + method + " " + res.statusCode),
              );
            try {
              resolve(JSON.parse(raw));
            } catch (e) {
              reject(e);
            }
          });
        },
      );
      req.on("error", reject);
      req.end(encoded);
    });
  }
  async list() {
    return (await this.call("GET", "")).items as Pod[];
  }
  async create(l: Lease): Promise<Pod> {
    return this.call("POST", "", template(l, this.image));
  }
  async remove(l: Lease) {
    assert(l.uid);
    await this.call("DELETE", "/" + l.name, {
      apiVersion: "v1",
      kind: "DeleteOptions",
      preconditions: { uid: l.uid },
    });
  }
  async deliver(p: Pod, a: Assignment) {
    const ip = p.status?.podIP;
    assert(ip && isIPv4(ip) && p.metadata.uid === a.binding.uid);
    const response = await fetch("http://" + ip + ":8081/v1/run", {
      method: "POST",
      body: JSON.stringify(a),
      redirect: "error",
      signal: AbortSignal.timeout(
        a.binding.generation.startsWith("c-") ? 140000 : 12000,
      ),
    });
    assert.equal(response.status, 200, "worker refusal");
    const reader = response.body!.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      assert(size <= limit);
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  }
}
