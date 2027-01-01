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


# A fresh start at a plain HTTP address of a local network, with the library in
# a folder of the host: setup, sign-in, and MCP by token only.
lan=marrvelous-check-$$
site=http://10.213.77.10:3000
token=$(openssl rand -hex 32)
work=$(mktemp -d)
mkdir -m 777 "$work/media"
trap 'docker rm -fv "$id" "$lan" >/dev/null 2>&1; docker network rm "$lan" >/dev/null 2>&1; rm -rf "$work"' EXIT
docker network create --subnet 10.213.77.0/24 "$lan" >/dev/null
docker run -d --name "$lan" --network "$lan" --ip 10.213.77.10 -e SITE_URL="$site" -e MCP_TOKEN="$token" -v "$work/media:/data" "$SERVICE_IMAGE" >/dev/null
curl --retry-all-errors --max-time 5 --retry 15 --retry-delay 2 --retry-connrefused -fsS "$site/api/health"
docker exec "$lan" sh -c 'test -w /data && test -w /state'
post() { curl --max-time 20 -sS -b "$work/cookies" -c "$work/cookies" -H "Origin: $site" -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' "$@"; }
mcp() { post -o /dev/null -w '%{http_code}' --data '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' "$@" "$site/mcp"; }
post -f --data '{"name":"status"}' "$site/api/action" | grep -F '"first":true'
test "$(mcp -H "Authorization: Bearer $token")" = 401
post -f --data '{"name":"setup","username":"Check","email":"check@example.com","password":"check-password"}' "$site/api/action" >/dev/null
post -f --data '{"name":"status"}' "$site/api/action" | grep -F '"session":null'
post -f --data '{"email":"check@example.com","password":"check-password"}' "$site/api/auth/sign-in/email" >/dev/null
post -f --data '{"name":"status"}' "$site/api/action" | grep -F '"session":{'
test "$(mcp)" = 401
test "$(mcp -H 'Authorization: Bearer wrong')" = 401
test "$(mcp -H "Authorization: Bearer $token")" = 200
