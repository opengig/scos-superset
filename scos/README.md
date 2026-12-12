# Heizen's Superset: everything that is ours

This repository is Heizen's fork of Apache Superset 6.1 (branch `heizen/6.1`, from the `6.1.0` tag), deployed as a Heizen
app through the Heizen Apps Platform. The repository root is Superset; everything the app needs beyond it is in this
folder, so an upgrade of Superset touches only the files listed in `../HEIZEN.md`.

| Where | What it is |
|---|---|
| `../superset/heizen/`, `../superset/mcp_service/report/` | Our Python inside Superset: the Heizen inbox recipient, org rules, the `create_alert` MCP tool. Upstream files we edit are listed in `../HEIZEN.md`. |
| `../Dockerfile` | Upstream's, with one stage added at the end (`heizen`) that layers the files below. |
| `superset/` | What that stage copies in: `superset_config.py`, `brand/`, and `run.sh`, the entrypoint that runs every Superset process. |
| `sidecar/` | The sign-in proxy, the Postgres-protocol adapter over the platform's SQL API, provisioning, the MCP bridge and the alert-notify endpoint. TypeScript, `@heizen-ontology/sdk`. |
| `heizen-app.json` | The app's manifest: name, slug, version, tools, and the four backend services. |
| `../heizen-apps.json` | Tells the platform where that manifest is and how the placeholder pages are built (it must sit at the repository's root). |
| `docker-compose.yml` | The same four services for a local run. Upstream's own compose files are a development stack and are not used. |

## The services (`heizen-app.json`)

The platform allows five services and 4 GiB per app, and only one built service may take calls, so Superset's several
processes share one container.

| Service | Is | Memory | Notes |
|---|---|---|---|
| `sidecar` | built from `sidecar/` | 512Mi | The one `http` service, port 3031, health `/_hx/bridge.js`. It also listens on 5452, the adapter Superset's databases connect to; Superset reaches it as `sidecar:5452`. |
| `superset` | built from the repository root (the `heizen` stage of its Dockerfile) | 2Gi | `scos/superset/run.sh` runs setup, gunicorn, one Celery worker with the scheduler (`-B`) and the MCP service. If one stops, the container exits and is restarted. |
| `redis` | `redis:7-alpine` | 256Mi | Celery broker and Superset's filter state. |
| `postgres` | `postgres:16-alpine` | 512Mi | Superset's metadata and the sidecar's state (table `sidecar_state`). |

The platform sets no plain environment values, only secrets and `HEIZEN_*`, so every address defaults to a service name
(`superset:8088`, `superset:5008`, `sidecar`, `redis`).

## Secrets to save on the app's Secrets page

| Name | For | Value |
|---|---|---|
| `BUILTIN_APPS_KEY` | `sidecar`, `superset` | Any long random string. Both derive their shared secrets from it (adapter signature, MCP token, alert-notify signature, Flask secret), so both must have the same one. **Keep it for the life of the app**: changing it signs everyone out and breaks the registered databases' trust. |
| `APP_URL` | `sidecar` | The console's origin, for example `https://console.example.com`. Where Superset may be framed and what links point to. |
| `SUPERSET_COOKIE_SECURE` | `superset` | `1` on https. |
| `POSTGRES_PASSWORD`, `DATABASE_URL` | | Generated and derived by the platform; save nothing. |
| `HEIZEN_BACKEND_SECRET`, `HEIZEN_WEBHOOK_SECRET`, `HEIZEN_APP_ID`, `HEIZEN_API_URL` | | Set by the platform when the app is connected to it. The sidecar uses them in place of deriving its own. |

## Deploying

1. Push this repository to GitHub and give the platform's GitHub installation access to it.
2. In the Apps Platform: **Apps → New app**, pick the repository and branch. The platform reads `heizen-apps.json`
   (no Build form needed) and the manifest's slug, `scos-superset`.
3. Save the secrets above, then **Deploy**. Raise `version` in `heizen-app.json` for every later deploy.
4. An admin installs the released version in the owner organization (approving the object types), after which each
   organization installs it from the Marketplace as before.
5. Heizen's operators add the app's `APP_BACKENDS` entry (`app_<rest>=https://app-<rest>.<apps domain>`) once.

The first build compiles Superset's frontend, which needs about 8 GB of memory and 10 to 20 minutes.

## Upgrading Superset

Merge the new release tag from `upstream` (`git remote -v`), resolve the few files listed in `../HEIZEN.md`, and run
`tests/unit_tests/reports/` and the sidecar's `pnpm test`.

## Local run

`cd scos && docker compose up -d --build`; see the header of `docker-compose.yml`. `.env.example` lists the few things you may set.

## Sidecar tests

```sh
cd scos/sidecar && pnpm install --frozen-lockfile && pnpm test && pnpm typecheck
```
