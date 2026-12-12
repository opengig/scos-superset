#!/bin/bash
# Everything Superset runs for one Heizen app, in one container: the platform allows five
# services an app and 4 GiB in all, and Superset by itself is a web server, a Celery worker,
# a scheduler, an MCP server and a one-off setup. If any process stops the container exits
# and the platform restarts it, so none is ever left dead behind a healthy-looking rest.
set -eu

until python - <<'PY'
import os, sys
from sqlalchemy import create_engine, text
url = os.environ.get("SUPERSET_DATABASE_URL") or os.environ["DATABASE_URL"].replace("postgresql://", "postgresql+psycopg2://", 1)
try:
    create_engine(url).connect().execute(text("select 1"))
except Exception as error:
    print("waiting for the database:", error.__class__.__name__, file=sys.stderr)
    sys.exit(1)
PY
do sleep 2; done

superset db upgrade
superset init
superset fab create-admin \
  --username "${SUPERSET_ADMIN_USER:-sidecar}" \
  --password "$(python -c 'import secrets; print(secrets.token_urlsafe(32))')" \
  --firstname Heizen --lastname Sidecar \
  --email "${SUPERSET_ADMIN_USER:-sidecar}@superset.invalid" || true

pids=()
gunicorn --bind 0.0.0.0:8088 --workers "${SUPERSET_WORKERS:-2}" --timeout 120 "superset.app:create_app()" & pids+=($!)
# -B runs the scheduler inside the one worker, so there is no second process to keep.
celery --app=superset.tasks.celery_app:app worker -B -O fair -c 1 \
  --pidfile "" -s /tmp/celerybeat-schedule & pids+=($!)
superset mcp run --host 0.0.0.0 --port 5008 & pids+=($!)

trap 'kill "${pids[@]}" 2>/dev/null || true' TERM INT
wait -n || true
echo "a Superset process stopped; exiting so the platform restarts the container" >&2
kill "${pids[@]}" 2>/dev/null || true
exit 1
