#!/bin/sh
# Only after verifying paused admissions. Exit nonzero on inconclusive evidence.
set -eu
ctx=$1
cluster=$2
node=$3
image=ghcr.io/goodguyryan/homeserver-opencode@sha256:ee52a0c0bb6e3a6d402cc9abe624e01aac121a8d8122337e70dde3016fdbc9ab
k() { kubectl --context "$ctx" --namespace opencode --request-timeout=10s "$@"; }
case "$ctx:$node" in
  kubernetes-admin@kubernetes:k8-worker[12])
    test "$(hostname -s)" = k8-cp1
    printf '%s\n' "$4" | grep -Eq '^[0-9a-f]{40}$'
    for app in homeserver-k8s homeserver-namespaces; do
      state=$(kubectl --context "$ctx" --namespace argocd --request-timeout=10s get application "$app" -o jsonpath='{.status.sync.revision} {.status.sync.status} {.status.health.status}')
      test "$state" = "$4 Synced Healthy"
    done
    test "$(k get pvc opencode-data -o jsonpath='{.metadata.uid} {.status.phase}')" = "$5 Bound"
    test "$(k get pod opencode-0 -o jsonpath='{.status.containerStatuses[0].ready}')" = true
    ;;
  k3d-oc-p3-61cc:k3d-oc-p3-61cc-server-0) ;;
  *) exit 2 ;;
esac
test "$(k get ns kube-system -o jsonpath='{.metadata.uid}')" = "$cluster"
test "$(k get pods -l app=scripted-controller -o jsonpath='{.items[*].status.containerStatuses[*].imageID}')" = "$image"
test "$(k get pvc scripted-state -o jsonpath='{.status.phase}')" = Bound
w() { kubectl --context "$ctx" --namespace opencode-workers --request-timeout=10s "$@"; }
workers=$(w get pods -o name)
test -z "$workers"
w get quota worker-pool
test "$(w get quota worker-pool -o jsonpath='{.status.hard.requests\.memory} {.status.hard.limits\.memory} {.status.used.requests\.memory} {.status.used.limits\.memory}')" = '20G 20G 0 0'
w get networkpolicy private-workers -o jsonpath='{.spec}{"\n"}'
for permission in 'create pods' 'create jobs.batch' 'get secrets'; do
  answer=$(w auth can-i $permission --as=system:serviceaccount:opencode-workers:scripted-worker) && exit 1
  test "$answer" = no
  echo "Worker denied $permission"
done

# Two tokenless pods without any application label. Only the random
# probe label can match a temporary policy. Never target another pod.
run=oc-net-$(od -An -N8 -tx1 /dev/urandom | tr -d ' ')
echo "Network check $run on $node"
cleanup() {
  trap - EXIT
  k delete pods,networkpolicies -l "opencode-probe=$run" --ignore-not-found --timeout=20s || exit 1
  remaining=$(k get pods,networkpolicies -l "opencode-probe=$run" -o name)
  test -z "$remaining" || exit 1
  echo "Removed $run probes and policies"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
pod() {
  k create -f - <<EOF
apiVersion: v1
kind: Pod
metadata:
  name: $run-$1
  labels: {opencode-probe: $run, probe-side: $1}
spec:
  activeDeadlineSeconds: 150
  terminationGracePeriodSeconds: 1
  nodeSelector: {kubernetes.io/hostname: $node}
  restartPolicy: Never
  automountServiceAccountToken: false
  enableServiceLinks: false
  securityContext:
    runAsUser: 1000
    runAsNonRoot: true
    seccompProfile: {type: RuntimeDefault}
  containers:
    - name: probe
      image: $image
      command: [node, "-e"]
      args:
        - |
          $2
      resources:
        requests: {cpu: 50m, memory: 64Mi}
        limits: {cpu: 200m, memory: 128Mi, ephemeral-storage: 32Mi}
      securityContext:
        readOnlyRootFilesystem: true
        allowPrivilegeEscalation: false
        capabilities: {drop: [ALL]}
EOF
  k wait --for=condition=Ready "pod/$run-$1" --timeout=30s
}
deny() {
  k create -f - <<EOF
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: $run-$1
  labels: {opencode-probe: $run}
spec:
  podSelector:
    matchLabels: {opencode-probe: $run, probe-side: $1}
  policyTypes: [$2]
EOF
}
expect() {
  # Require three consecutive new sockets with the same result.
  for i in 1 2 3 4 5 6 7 8 9 10; do
    sleep 1
    sample=$(k logs "$run-client" -c probe --tail=3)
    for code in $1; do
      if [ "$sample" = "$(printf '%s\n' "$code" "$code" "$code")" ]; then
        echo "$2 verified ($code x3)"
        return
      fi
    done
  done
  echo "Inconclusive $2 check ($sample). Keep admissions paused." >&2
  exit 1
}
pod server "require('net').createServer(s=>s.end('$run')).listen(18081,'0.0.0.0')"
ip=$(k get pod "$run-server" -o jsonpath='{.status.podIP}')
printf '%s\n' "$ip" | grep -Eq '^10\.([0-9]{1,3}\.){2}[0-9]{1,3}$'
pod client "setInterval(()=>{const s=require('net').connect(18081,'$ip');s.setTimeout(850,()=>{s.destroy();console.log('timeout')});s.on('error',e=>console.log(e.code));s.once('data',b=>{s.destroy();console.log(b.toString()==='$run'?'ok':'wrong')})},1000)"
expect ok baseline
for pair in 'client Egress' 'server Ingress'; do
  set -- $pair
  deny "$1" "$2"
  # Some plugins actively reject new sockets instead of dropping packets.
  expect 'timeout EHOSTUNREACH ENETUNREACH ECONNREFUSED EACCES' "$2"
  k delete networkpolicy -l "opencode-probe=$run" --timeout=10s
  expect ok recovery
done
