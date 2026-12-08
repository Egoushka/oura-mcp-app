#!/usr/bin/env bash
# Clean-install check: does a stranger get a working oura-mcp-app from the latest published release?
# Runs with nothing from this checkout: a fresh HOME, an empty working directory, the release's
# source archive from GitHub (public, no login; GH_TOKEN is used only if set, to avoid rate limits).
# Needs on PATH: bash, curl, tar, node (>=24) and npm.
#
# Steps: latest release -> download -> npm ci -> npm run build -> first run (start the server, ask
# for its health and tool list) -> npm run doctor. A bare machine has no Oura warehouse, so doctor
# must fail the database checks and nothing else; any other failing check fails this script.
# No release yet is a failure, never a skip.
set -euo pipefail

repo="${OUTSIDER_REPO:-Egoushka/oura-mcp-app}"

fail() { echo "OUTSIDER-FAIL: $*" >&2; exit 1; }

for tool in curl tar node npm; do
  command -v "$tool" >/dev/null || fail "$tool is not on PATH"
done

work=$(mktemp -d)
server_pid=
cleanup() {
  [ -z "$server_pid" ] || kill "$server_pid" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

export HOME="$work/home"
mkdir -p "$HOME" "$work/cwd"
cd "$work/cwd"

github() { # github <url> [curl args...]
  local url=$1
  shift
  if [ -n "${GH_TOKEN:-}" ]; then
    curl -fsSL -H "Authorization: Bearer $GH_TOKEN" "$@" "$url"
  else
    curl -fsSL "$@" "$url"
  fi
}

echo "== latest release of $repo"
release=$(github "https://api.github.com/repos/$repo/releases/latest") \
  || fail "no published release of $repo (or the GitHub API refused): cut the first release from a tag"
tag=$(printf '%s' "$release" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).tag_name||""))')
[ -n "$tag" ] || fail "the latest release of $repo has no tag name"
echo "release $tag"

echo "== download and install"
github "https://github.com/$repo/archive/refs/tags/$tag.tar.gz" -o release.tar.gz \
  || fail "could not download the source archive of $tag"
mkdir app
tar -xzf release.tar.gz -C app --strip-components=1 || fail "the archive of $tag is not a tarball"
cd app
npm ci >"$work/npm-ci.log" 2>&1 || { tail -n 30 "$work/npm-ci.log" >&2; fail "npm ci failed"; }
npm run build >"$work/build.log" 2>&1 || { tail -n 30 "$work/build.log" >&2; fail "npm run build failed"; }

echo "== first run"
port=$(node -e 'const s=require("node:net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
# No warehouse here: the server starts without one and only queries it when the tool is called.
PORT="$port" DATABASE_URL="postgres://nobody@127.0.0.1:1/none" node dist/main.js >"$work/server.log" 2>&1 &
server_pid=$!
until curl -fs "http://127.0.0.1:$port/healthz" >/dev/null 2>&1; do
  kill -0 "$server_pid" 2>/dev/null || { cat "$work/server.log" >&2; fail "the server exited before it answered /healthz"; }
  sleep 0.25
done
echo "healthz ok"
tools=$(curl -fsS -X POST "http://127.0.0.1:$port/mcp" \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}') || fail "tools/list over /mcp failed"
case "$tools" in
  *oura_trend*) echo "tool oura_trend listed" ;;
  *) fail "tools/list did not name oura_trend: $tools" ;;
esac
kill "$server_pid" 2>/dev/null || true
wait "$server_pid" 2>/dev/null || true
server_pid=

echo "== doctor"
status=0
report=$(npm run --silent doctor 2>&1) || status=$?
printf '%s\n' "$report"
for heading in "## Tool" "## Platform" "## Configuration" "## Checks"; do
  printf '%s\n' "$report" | grep -qxF "$heading" || fail "doctor report has no '$heading' section"
done
failed=$(printf '%s\n' "$report" | sed -n 's/^- \[fail\] \([^:]*\):.*/\1/p')
if [ "$status" -ne 0 ]; then
  [ -n "$failed" ] || fail "doctor exited $status with no failed check"
  for name in $failed; do
    case "$name" in
      database-*) ;; # expected: a stranger's bare machine has no Oura warehouse
      *) fail "doctor check '$name' failed" ;;
    esac
  done
fi
echo "OUTSIDER-OK $repo $tag"
