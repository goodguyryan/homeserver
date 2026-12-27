#!/bin/sh
# Only after verifying paused admissions. Exit nonzero on inconclusive evidence.
set -eu
ctx=$1
cluster=$2
node=$3
image=ghcr.io/goodguyryan/homeserver-opencode@sha256:51a9acff6640cfd744353781210050cb33be542659a551bc3b948a93ef1ad76f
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
actual=$(k get pods -l app=scripted-controller -o jsonpath='{.items[*].status.containerStatuses[*].imageID}')
echo "Controller image $actual"
test "$actual" = "$image"
test "$(k get pvc scripted-state -o jsonpath='{.status.phase}')" = Bound
# Recheck durable state immediately before probes, even if the operator's
# report predates the rollout. An unknown schema fails closed.
if [ "$ctx" = kubernetes-admin@kubernetes ]; then
  test "$(k get pvc managed-account -o jsonpath='{.status.phase}')" = Bound
  test "$(k get pods -l app=managed-provider -o jsonpath='{.items[*].status.containerStatuses[?(@.name=="sender")].imageID}')" = "$image"
  test "$(k get pods -l app=managed-provider -o jsonpath='{.items[*].status.initContainerStatuses[?(@.name=="install")].imageID}')" = "$image"
  test "$(k get pods -l app=managed-provider -o jsonpath='{.items[*].spec.automountServiceAccountToken}')" = false
  test "$(k get pods -l app=managed-provider -o jsonpath='{.items[*].spec.nodeName}')" = "$(k get pods -l app=scripted-controller -o jsonpath='{.items[*].spec.nodeName}')"
  test "$(k get networkpolicy managed-provider -o jsonpath='{.spec.ingress[*]}')" = ""
  k exec deploy/managed-provider -c sender -- node dist/provider-main.js ready
  k exec deploy/managed-provider -c opencode -- sh -ec 'test ! -e /state/tasks.db && test ! -e /flash/key && test ! -e /var/run/secrets/kubernetes.io/serviceaccount/token'
  k exec deploy/scripted-controller -- node -e '
    const db = new (require("node:sqlite").DatabaseSync)("/state/tasks.db",{readOnly:true})
    const assert = require("node:assert/strict")
    assert.equal(db.prepare("SELECT enabled FROM switch").get().enabled,0)
    assert(["paused","disabled"].includes(db.prepare("SELECT state FROM inference_policy").get().state))
    assert(!db.prepare("SELECT 1 FROM jobs WHERE finished IS NULL").get())
    assert(!db.prepare("SELECT 1 FROM development WHERE state IN (?,?)").get("queued","running"))
    assert(!db.prepare("SELECT 1 FROM leases WHERE released IS NULL").get())
    assert(!db.prepare("SELECT 1 FROM provider_queue WHERE state IN (?,?)").get("queued","sending"))
    db.close()'
fi
w() { kubectl --context "$ctx" --namespace opencode-workers --request-timeout=10s "$@"; }
workers=$(w get pods -o name)
test -z "$workers"
w get quota worker-pool
test "$(w get quota worker-pool -o jsonpath='{.status.hard.requests\.memory} {.status.hard.limits\.memory} {.status.used.requests\.memory} {.status.used.limits\.memory}')" = '20G 20G 0 0'
w get networkpolicy private-workers -o jsonpath='{.spec}{"\n"}'
test "$(w get networkpolicy -o name)" = networkpolicy.networking.k8s.io/private-workers
test "$(w get networkpolicy private-workers -o jsonpath='{.spec.podSelector} {.spec.policyTypes[*]} {.spec.egress[*]}')" = '{} Ingress Egress '
test "$(w get networkpolicy private-workers -o jsonpath='{.spec.ingress[*].from[*].namespaceSelector.matchLabels.kubernetes\.io/metadata\.name} {.spec.ingress[*].from[*].podSelector.matchLabels.app} {.spec.ingress[*].ports[*].port}')" = 'opencode scripted-controller 8081'
test "$(w get sa scripted-worker -o jsonpath='{.automountServiceAccountToken}')" = false
test "$(w get validatingadmissionpolicy opencode-scripted-workers -o jsonpath='{.spec.failurePolicy}')" = Fail
test "$(w get validatingadmissionpolicybinding opencode-scripted-workers -o jsonpath='{.spec.validationActions[*]}')" = Deny
for permission in 'create pods' 'create jobs.batch' 'get secrets'; do
  answer=$(w auth can-i $permission --as=system:serviceaccount:opencode-workers:scripted-worker) && exit 1
  test "$answer" = no
  echo "Worker denied $permission"
done

# Three tokenless pods without any application label. Only the random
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
  entry='[node, "-e"]'
  if [ "$1" = isolated ]; then entry='["/isolate", node, "-e"]'; fi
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
      command: $entry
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
  if [ "$1" = isolated ]; then
    # This is a one-shot check. Ready can precede Node startup or be
    # missed altogether. Require its terminal result and exact evidence.
    for i in $(seq 1 30); do
      state=$(k get pod "$run-isolated" -o jsonpath='{.status.phase} {.status.containerStatuses[0].state.terminated.exitCode} {.status.containerStatuses[0].state.terminated.reason} {.status.containerStatuses[0].state.waiting.reason}')
      case "$state" in
        Succeeded*|Failed*) break ;;
      esac
      sleep 1
    done
    echo "Isolation probe $node status $state"
    case "$state" in
      'Succeeded 0 '*) ;;
      'Failed 41 '*) echo "Isolation failed. Unexpected token, provider variable or state mount."; return 1 ;;
      'Failed 42 '*) echo "Isolation failed. Outbound connection succeeded."; return 1 ;;
      'Failed 43 '*) echo "Isolation inconclusive. Connection failed without EPERM."; return 1 ;;
      'Failed 44 '*) echo "Isolation inconclusive. Connection timed out."; return 1 ;;
      *) echo "Isolation probe did not complete successfully."; return 1 ;;
    esac
    for i in 1 2 3 4 5; do
      marker=$(k logs "$run-isolated" -c probe --limit-bytes=128) || return 1
      case "$marker" in
        'isolated EPERM') return 0 ;;
        '') sleep 1 ;;
        *) echo "Unexpected isolation evidence. Keep admissions paused."; return 1 ;;
      esac
    done
    echo "Isolation result missing after completion. Keep admissions paused."
    return 1
  fi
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
# A separate tokenless peer uses the exact production filter on this node.
# No NetworkPolicy selects it. Require EPERM from the first connect while
# the ordinary client is successfully receiving the server's run marker.
pod isolated "const fs=require('fs');if(fs.existsSync('/var/run/secrets/kubernetes.io/serviceaccount/token')||fs.existsSync('/state')||Object.keys(process.env).some(k=>/PASSWORD|API_KEY|AUTH_TOKEN/.test(k)))process.exit(41);require('net').connect(18081,'$ip').setTimeout(3000,()=>process.exit(44)).on('connect',()=>process.exit(42)).on('error',e=>{if(e.code!=='EPERM')process.exit(43);console.log('isolated EPERM')})"
echo "Immediate /isolate denial EPERM on $node, no token, provider key variables or state mount"
expect ok control
for pair in 'client Egress' 'server Ingress'; do
  set -- $pair
  deny "$1" "$2"
  # Some plugins actively reject new sockets instead of dropping packets.
  expect 'timeout EHOSTUNREACH ENETUNREACH ECONNREFUSED EACCES' "$2"
  k delete networkpolicy -l "opencode-probe=$run" --timeout=10s
  expect ok recovery
done
