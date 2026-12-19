#!/bin/sh
# Read-only. Run on the confirmed admin host with the explicit context as $1.
set -eu
test "$(hostname -s)" = k8-cp1
ctx=${1:-}
if [ -z "$ctx" ]; then
  contexts=$(kubectl config get-contexts -o name)
  case "$contexts" in
    ''|*'
'*) printf 'Specify the verified context explicitly. Available names\n%s\n' "$contexts"; exit 2 ;;
    *) ctx="$contexts" ;;
  esac
fi
printf 'Admin host %s, context %s\n' "$(hostname -s)" "$ctx"
k() { ns="$1"; shift; kubectl --context "$ctx" --namespace "$ns" --request-timeout=12s "$@"; }
test "$(k argocd get application homeserver-k8s -o jsonpath='{.spec.source.repoURL}')" = https://github.com/goodguyryan/homeserver.git
test "$(k argocd get application homeserver-k8s -o jsonpath='{.spec.source.targetRevision}')" = main
test "$(k argocd get application homeserver-k8s -o jsonpath='{.spec.source.path}')" = k8s/apps
test "$(k argocd get application homeserver-namespaces -o jsonpath='{.spec.source.path}')" = k8s/namespaces
test "$(k opencode get ingress opencode -o jsonpath='{.spec.ingressClassName}')" = tailscale
test "$(k opencode get statefulset opencode -o jsonpath='{.spec.template.spec.volumes[?(@.name=="opencode-data")].persistentVolumeClaim.claimName}')" = opencode-data
k default get ns kube-system opencode argocd -o custom-columns=NAME:.metadata.name,UID:.metadata.uid
k argocd get application homeserver-k8s homeserver-namespaces -o custom-columns=NAME:.metadata.name,BRANCH:.spec.source.targetRevision,PATH:.spec.source.path,REV:.status.sync.revision,SYNC:.status.sync.status,HEALTH:.status.health.status,PRUNE:.spec.syncPolicy.automated.prune
k argocd get application homeserver-k8s -o jsonpath='{range .status.resources[?(@.status!="Synced")]}{.kind}{" "}{.namespace}{" "}{.name}{" "}{.status}{"\n"}{end}'
k opencode get statefulset,pod,svc,ingress,pvc
k opencode get pod opencode-0 -o custom-columns=NAME:.metadata.name,UID:.metadata.uid,IMAGE:.status.containerStatuses[0].imageID,NODE:.spec.nodeName,TOKEN:.spec.automountServiceAccountToken
k opencode get pvc opencode-data -o custom-columns=UID:.metadata.uid,VOLUME:.spec.volumeName,STATE:.status.phase
k opencode get endpoints opencode
k default get nodes -o 'custom-columns=NAME:.metadata.name,VERSION:.status.nodeInfo.kubeletVersion,CPU:.status.allocatable.cpu,MEMORY:.status.allocatable.memory,TAINT:.spec.taints[*].effect,UNSCHEDULABLE:.spec.unschedulable'
k default describe nodes | awk '/^Name:/{n=$2} /^Allocated resources:/{a=1} /^Events:/{a=0} a && /^  (cpu|memory|ephemeral-storage) /{print n,$0}'
k default get storageclass
k kube-system get daemonset
k default get svc kubernetes
k default get endpoints kubernetes
k tailscale get pods -o 'custom-columns=NAME:.metadata.name,STATE:.status.phase' | grep -E 'opencode|operator' || true
k default api-resources --api-group admissionregistration.k8s.io | grep validatingadmissionpolic
k default get ns opencode-workers --ignore-not-found
k opencode get pvc scripted-state --ignore-not-found
k opencode get deploy scripted-controller --ignore-not-found
k opencode-workers auth can-i list pods || true
k opencode-workers auth can-i watch pods || true
k opencode auth can-i get pods || true
k argocd auth can-i get applications.argoproj.io || true
k opencode-workers auth can-i create pods --as=system:serviceaccount:opencode-workers:scripted-worker || true
k opencode-workers auth can-i get secrets --as=system:serviceaccount:opencode-workers:scripted-worker || true
printf 'Read-only preflight finished\n'
