# Jellyfin

Argo CD watches `main`. The two applications reconcile independently.
For the first rollout, let `homeserver-namespaces` create the
[namespace](../k8s/namespaces/namespaces.yaml) before `homeserver-k8s` syncs
[storage](../k8s/apps/jellyfin-storage.yml) and the
[Deployment, Service and Ingress](../k8s/apps/jellyfin.yml). If both changes
land together and the app sync fails because the namespace is missing,
retry it once the namespace exists.

## Before first sync

- Confirm the [cluster guide's](../website/frontend/content/blog/k8s-cluster.mdx)
  Rancher local-path provisioner is installed and accepts the new, non-default
  `jellyfin-local-retain` StorageClass. Argo CD needs permission to create
  that cluster-scoped resource. The existing default class stays unchanged.
- Check disk space on eligible Linux workers and adjust the requests below
  before binding. The [local-path provisioner](https://github.com/rancher/local-path-provisioner#readme)
  does not enforce size limits. Monitor actual disk use, especially during
  transcoding. All three volumes can share one disk.
- Confirm the existing [Tailscale ingress operator](https://tailscale.com/docs/kubernetes-operator/ingress),
  MagicDNS and HTTPS certificates are enabled and the name `jellyfin` is free.
  Restrict access to trusted administrators until setup is complete.

## Persistent storage

| Claim | Request | Mount | Contents |
| --- | ---: | --- | --- |
| `jellyfin-config` | 32 GiB | `/config` read/write | SQLite database, users, settings, metadata and custom artwork |
| `jellyfin-cache` | 32 GiB | `/cache` read/write | Generated thumbnails, cache and transcodes |
| `jellyfin-media` | 256 GiB | `/media` read-only | Original videos, photos and accompanying artwork |

The three independent `ReadWriteOnce` claims bind when the first pod is
scheduled (`WaitForFirstConsumer`). Keep the claims and Deployment in the
same sync wave. The volumes stay on that worker. A worker outage can leave
Jellyfin pending, and disk loss requires a backup.

The single-replica `Recreate` Deployment stops the old pod during upgrades.
The replacement reuses the same claims even if the Deployment is recreated.
Keep the namespace, claim names and mount paths stable. Never run a second
server against the same database.

Argo CD skips pruning and deletion of the claims and class. The namespace
requires confirmation. Direct namespace deletion still removes its claims.
`Retain` preserves the backing volumes after claim deletion. A recreated
claim can bind to **empty storage**. If a claim is lost, pause reconciliation
and recover the original retained PV binding or restore a backup before
starting Jellyfin.

## First run and verification

After an approved sync, use a verified homelab context for these read-only checks.

```powershell
kubectl -n jellyfin get pvc -o wide
$volumes = kubectl -n jellyfin get pvc -o jsonpath='{.items[*].spec.volumeName}'
if ($volumes) {
    kubectl get pv ($volumes -split ' ') -o custom-columns='PV:.metadata.name,CLAIM:.spec.claimRef.name,RECLAIM:.spec.persistentVolumeReclaimPolicy,PATH:.spec.local.path'
}
kubectl -n jellyfin get pods,service,ingress -o wide
```

Check that all three claims are bound, their PVs show `Retain`, and the pod
is ready. Record the worker, PV names and paths for recovery. The class
requests local volumes so Kubernetes can apply `fsGroup: 1000`. Verify UID/GID
1000 can write config and cache and read and traverse the media tree.

No shared media claim was found in this repository. The new media volume
starts empty. From outside Jellyfin, **copy** files into the
verified media PV directory on its worker, keeping the originals backed up.
Grant group 1000 read access to files and read and execute access to directories.
Keep sidecar edits external and save Jellyfin-managed artwork under `/config`.

Open the HTTPS hostname shown by the Ingress from the tailnet, create the
admin account and add libraries under `/media`. Tailscale terminates TLS and
forwards to the ClusterIP Service on TCP 8096. Check playback. After a
redeployment, compare PV names and verify users, library paths and artwork
are unchanged.

## Upgrades, custom images and recovery

1. **Back up before changing images.** Record the current image including
   its digest. Set `spec.replicas` to `0` through GitOps and wait for the pod
   to terminate. Argo CD self-healing can undo a manual scale change.
   Copy the entire stopped `/config` volume off the worker, preserving
   ownership and permissions. Back up media separately, including sidecars.
   Cache can be regenerated. Test recovery on an isolated copy.
2. **Change the image.** Replace the entire `image:` value in
   [jellyfin.yml](../k8s/apps/jellyfin.yml), including the old digest, with
   the new repository and pinned tag or tag plus matching digest. A compatible
   build must start as UID/GID 1000, preserve the [official image's data layout](https://jellyfin.org/docs/general/installation/container/),
   support the existing database, and serve HTTP on 8096 with `/health`.
   Ensure workers can pull it. Restore one replica and verify as above.
   If a migration may exceed 30 minutes, increase the startup probe's
   `failureThreshold` and the Deployment's `progressDeadlineSeconds` before starting.
3. **Recover a failed upgrade.** [Jellyfin migrations can prevent downgrades](https://jellyfin.org/docs/general/administration/backup-and-restore/).
   Stop the pod through GitOps again and preserve the failed state separately.
   Restore the complete pre-upgrade config backup to a clean volume at
   `/config` with the original permissions. Verify the media paths, select
   the matching old image and only then return to one replica. Reverting
   the image alone cannot undo a database migration.
