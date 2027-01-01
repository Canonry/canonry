#!/usr/bin/env bash
# Run against a locally built image. Requires Docker, curl and jq.
set +x
set -euo pipefail
image=${1:-canonry:ci}
host=canonry.example.test
projects=/api/v1/projects
container=
volume=
body=$(mktemp)
cleanup() {
  rm -f "$body"
  if [[ -n $container ]]; then docker rm -f "$container" >/dev/null; fi
  if [[ -n $volume ]]; then docker volume rm "$volume" >/dev/null; fi
}
trap cleanup EXIT
volume=$(docker volume create)

fail() { echo "$*" >&2; exit 1; }
start_container() {
  local port=$1
  shift
  container=$(docker run -d --pull never --user node -p "127.0.0.1::$port" -v "$volume:/data/canonry" \
    -e PORT="$port" -e CANONRY_TELEMETRY_DISABLED=1 -e CANONRY_DISABLE_UPDATE_CHECK=1 "$@" "$image")
  base="http://$(docker port "$container" "$port/tcp")"
  for _ in {1..60}; do
    if curl -q --noproxy '*' -fs --max-time 2 "$base/health" |
      jq -e '.status == "ok" and .service == "canonry"' >/dev/null; then return; fi
    [[ $(docker inspect -f '{{.State.Running}}' "$container") == true ]] || fail "Container exited during startup"
    sleep 1
  done
  fail "Timed out waiting for $base/health"
}

stop_container() {
  local logs
  docker stop "$container" >/dev/null
  logs=$(docker logs "$container" 2>&1)
  [[ $logs != *"$key"* ]] || fail "The generated API key appeared in container logs"
  docker rm "$container" >/dev/null
  container=
}

request() {
  local expected=$1 domain=$2 path=$3 status
  shift 3
  status=$(curl -q --noproxy '*' -sS --max-time 10 -o "$body" -w '%{http_code}' -H "Host: $domain" "$@" "$base$path")
  [[ $status == "$expected" ]] || fail "$domain$path returned $status, expected $expected"
}

# Keep the generated key out of logs and process arguments.
read_key() { docker exec "$container" sed -n 's/^apiKey: //p' /data/canonry/config.yaml; }
authenticated() { request "$@" -H @- <<<"Authorization: Bearer $key"; }

start_container 4808 -e 'CANONRY_PUBLIC_URL=   ' -e "RENDER_EXTERNAL_URL=https://$host"
key=$(read_key)
[[ $key == cnry_?* ]] || fail "Missing generated API key"
request 200 "$host" /
grep -Fq 'window.__CANONRY_CONFIG__' "$body" || fail "Dashboard missing"
request 401 "$host" "$projects"
jq -e '.error.code == "AUTH_REQUIRED"' "$body" >/dev/null
authenticated 403 unknown.example.test "$projects"
jq -e '.error.code == "FORBIDDEN"' "$body" >/dev/null
authenticated 200 "$host" "$projects"
jq -e '. == []' "$body" >/dev/null
authenticated 201 "$host" "$projects" -H 'Content-Type: application/json' \
  -d '{"name":"smoke","displayName":"Smoke","canonicalDomain":"smoke.example.test","country":"US","language":"en"}'
project=$(jq -er '.id' "$body")
stop_container

# The saved URL must win over a platform hint even when the assigned port changes.
start_container 4809 -e CANONRY_PUBLIC_URL= -e FLY_APP_NAME=other
[[ $(read_key) == "$key" ]] || fail "API key changed on restart"
authenticated 200 "$host" "$projects"
jq -e --arg id "$project" 'map(.id) == [$id]' "$body" >/dev/null
docker exec "$container" cnry project list --format json | jq -e --arg id "$project" 'map(.id) == [$id]' >/dev/null
stop_container
echo "Docker smoke passed"
