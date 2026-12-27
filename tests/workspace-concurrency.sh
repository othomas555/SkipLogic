#!/usr/bin/env bash
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
query="SET ROLE service_role; SELECT public.provision_subscriber_workspace('10000000-0000-0000-0000-000000000004','race@example.test','Concurrent Skips','Race Owner');"
psql -X -v ON_ERROR_STOP=1 -Atc "$query" >"$tmp/a" &
a=$!
psql -X -v ON_ERROR_STOP=1 -Atc "$query" >"$tmp/b" &
b=$!
wait "$a"
wait "$b"
python3 - "$tmp/a" "$tmp/b" <<'PY'
import json, sys
def read(path):
    with open(path) as f:
        return next(json.loads(line) for line in f if line.startswith("{"))
a,b=map(read,sys.argv[1:])
assert a["subscriber_id"] == b["subscriber_id"]
assert sorted([a["already"], b["already"]]) == [False, True]
print("Concurrent calls returned one workspace; one was a retry")
PY
test "$(psql -X -v ON_ERROR_STOP=1 -Atc "SELECT count(*) FROM public.subscribers WHERE primary_email='race@example.test';")" = 1
