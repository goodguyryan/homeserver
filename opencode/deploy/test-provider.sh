#!/usr/bin/env bash
# CI only. Disposable volumes, isolated loopback, no host ports or provider keys.
set -euo pipefail
: "${IMAGE:?managed build required}"
cli=$(awk '/name: opencode$/ && /- name:/ {getline; print $2; exit}' opencode/deploy/provider.yaml)
[[ "$cli" =~ ^ghcr.io/goodguyryan/homeserver-opencode:sha-[0-9a-f]+@sha256:[a-f0-9]{64}$ ]]
runtime=$(docker volume create)
server=
cleanup() {
  if [[ -n "$server" ]]; then docker rm -f "$server" >/dev/null; fi
  docker volume rm "$runtime" >/dev/null
}
trap cleanup EXIT
docker run --rm --user 0 --network none -v "$runtime:/managed" "$IMAGE" chown 1000:1000 /managed
locked=(--read-only --cap-drop ALL --security-opt no-new-privileges)
docker run --rm --network none "${locked[@]}" -v "$runtime:/managed" "$IMAGE" node dist/provider-main.js install
server=$(docker run -d --network none "${locked[@]}" --tmpfs /tmp --tmpfs /home/opencode:uid=1000,gid=1000 \
  -v "$runtime:/managed:ro" -e XDG_CONFIG_HOME=/managed/config -e OPENCODE_DISABLE_AUTOUPDATE=1 \
  -e OPENCODE_DISABLE_MODELS_FETCH=1 -e OPENCODE_DISABLE_LSP_DOWNLOAD=1 -e OPENCODE_DISABLE_CLAUDE_CODE=1 \
  --entrypoint /bin/sh "$cli" -ec 'umask 077; export OPENCODE_PASSWORD="$(cat /managed/rpc)"; cd /managed/empty; exec opencode serve --hostname 127.0.0.1 --port 4196')
for n in {1..10}; do
  if docker run --rm --network "container:$server" "${locked[@]}" -v "$runtime:/managed:ro" "$IMAGE" node dist/provider-main.js ready; then
    echo 'Managed OpenCode guard answered on isolated loopback'
    exit 0
  fi
  sleep 2
done
exit 1
