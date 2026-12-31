#!/bin/bash
# Never uses an existing PostgreSQL server.
set -euo pipefail
cd "$(dirname "$0")/.."
base=$(mktemp -d /tmp/tracelog-test.XXXXXXXX)
trap 'pg_ctl -D "$base/db" -m immediate stop >/dev/null 2>&1 || true; rm -rf -- "$base"' EXIT
umask 077
openssl rand -hex 24 > "$base/password"
initdb -D "$base/db" --locale=C --encoding=UTF8 -U trace --pwfile="$base/password" --auth=scram-sha-256 >/dev/null
openssl req -new -x509 -nodes -days 1 -subj /CN=localhost -keyout "$base/db/server.key" -out "$base/db/server.crt" 2>/dev/null
port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
pg_ctl -D "$base/db" -o "-p $port -h 127.0.0.1 -k $base -c ssl=on" -l "$base/log" -w start
TRACELOG_TEST_URL="postgresql://trace:$(cat "$base/password")@127.0.0.1:$port/postgres?sslmode=require" cargo test --release --manifest-path src-tauri/Cargo.toml -- --include-ignored
