#!/usr/bin/env bash
set -euo pipefail
: "${SERVICE_IMAGE:?}" "${SERVICE_DEFINITION:?}"
grep -Fq "$SERVICE_IMAGE" "$SERVICE_DEFINITION"
id=$(docker run -d -p 127.0.0.1::3000 "$SERVICE_IMAGE")
trap 'docker rm -fv "$id" >/dev/null' EXIT
addr=$(docker port "$id" 3000/tcp | head -1)
curl --retry-all-errors --max-time 5 --retry 15 --retry-delay 2 --retry-connrefused -fsS "http://$addr/api/health"
status=$(curl --max-time 10 -sS -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' --data '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' "http://$addr/mcp")
test "$status" = 401
