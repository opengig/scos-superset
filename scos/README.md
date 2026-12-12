# Heizen's Superset: everything that is ours

This repository is Heizen's fork of Apache Superset 6.1 (branch `heizen/6.1`, from the `6.1.0` tag), deployed as a Heizen
app (see "How it is deployed today" below). The repository root is Superset; everything the app needs beyond it is in this
folder, so an upgrade of Superset touches only the files listed in `../HEIZEN.md`.

| Where | What it is |
|---|---|
| `../superset/heizen/`, `../superset/mcp_service/report/` | Our Python inside Superset: the Heizen inbox recipient, org rules, the `create_alert` MCP tool. Upstream files we edit are listed in `../HEIZEN.md`. |
| `../Dockerfile` | Upstream's, with one stage added at the end (`heizen`) that layers the files below. |
| `superset/` | What that stage copies in: `superset_config.py`, `brand/`, and `run.sh`, the entrypoint that runs every Superset process. |
| `sidecar/` | The sign-in proxy, the Postgres-protocol adapter over the platform's SQL API, provisioning, the MCP bridge and the alert-notify endpoint. TypeScript, `@heizen-ontology/sdk`. |
| `heizen-app.json` | Dormant: the app's manifest for the Apps Platform (see below). |
| `../heizen-apps.json` | Tells the platform where that manifest is and how the placeholder pages are built (it must sit at the repository's root). |
| `deploy/docker-compose.yml` | The production stack, rolled out by `../.github/workflows/deploy-superset.yml`. |
| `docker-compose.yml` | The same four services for a local run. Upstream's own compose files are a development stack and are not used. |

## The services (Apps Platform manifest, dormant)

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

## How it is deployed today: beside the platform, like Metabase

The Apps Platform's ingress drops cookies in both directions, and Superset (and the sidecar's sign-in) keep their
sessions in cookies, so the UI cannot be served through it. Until that changes, Superset runs on its own host as a
sidecar app (`../../Supply-Chain-OS/applications/sidecar-apps.md`), exactly as Metabase does:

- `deploy/docker-compose.yml` runs `postgres`, `redis`, `superset` and the `sidecar`. **Only the sidecar's port (3031) is
  published**: it is the proxy that signs people in, and Superset trusts the user it names, so Superset itself
  (8088, and the MCP service on 5008) must never be reachable from outside the compose network.
- `../.github/workflows/deploy-superset.yml` builds the two images from this repository, pushes them to ECR and rolls
  the stack on the Superset host. It runs from a manual dispatch, or from a push to `heizen/6.1` whose message
  contains `deploy superset`. The frontend compiles during the build: about 8 GB of memory.
- The platform needs two one-time values in its environment (Studio): `SUPERSET_FRAME_URL`, the proxy's public https
  origin, which must be same-site with the console. It feeds `APP_FRAMES` (the console frames it) and
  `APP_BACKENDS` (the app host forwards the webhook and tools to it).
- The app's manifest is `applications/superset/application.json` in the Scos-application repository, read by the
  platform at boot, with `"pages": "external"`. A change to the manifest (a new tool, a version bump) therefore rides a
  platform deploy; everything in this repository ships from here with no platform redeploy.

### Values the stack needs (`.env`, from Studio)

| Name | Value |
|---|---|
| `BUILTIN_APPS_KEY` | The platform's own value, so both sides derive the same secrets. Never change it. |
| `API_URL`, `APP_URL` | The data plane's and the console's public origins. `API_URL` must equal the identity tokens' issuer exactly. |
| `SUPERSET_FRAME_URL` | The proxy's public origin (the same value the platform's environment holds). |
| `SUPERSET_DB_PASSWORD` | Any long random string; Postgres's password. |
| `SUPERSET_APP_NAME`, `SUPERSET_LOGO`, `SUPERSET_FAVICON`, `SUPERSET_ORG_THEMES` | Optional look and feel. |

The workflow adds `IMAGE_PREFIX`, `IMAGE_TAG` and `SIDECAR_PORT`.

### People

A Superset user is made for each person per organization, named `u-<hex>`, holding only that organization's role. By default that happens when the person first opens Superset, so owner pickers list only people who have, and an alert notice cannot reach an owner who has never signed in (no address is known yet).

When the installed manifest asks for `requires.members` and the admin approved it, the sidecar reads the organization's members (`heizen.members.list()`, SDK 0.10.0) and makes every user, with their address, on `installation.created` and `installation.updated`, at start, and at most every ten minutes after a sign-in. People who are gone or turned off are deactivated in the same pass, but only after a full read. Without the approval the read is refused with a 403 and nothing changes: people are made as they sign in, as before.

## Dormant: the Apps Platform deploy

`heizen-app.json`, `../heizen-apps.json` and `pages/` describe the app for the Apps Platform (four services, the secrets
it would hold, a placeholder page). They are kept, valid against the platform's manifest checker, for the day its
ingress can carry a session; nothing deploys from them now. If that day comes, the saved secrets are `BUILTIN_APPS_KEY`,
`APP_URL` and `SUPERSET_COOKIE_SECURE=1`, and the sidecar reads the platform's `HEIZEN_*` values when they exist.

## Upgrading Superset

Merge the new release tag from `upstream` (`git remote -v`), resolve the few files listed in `../HEIZEN.md`, and run
`tests/unit_tests/reports/` and the sidecar's `pnpm test`.

## Local run

`cd scos && docker compose up -d --build`; see the header of `docker-compose.yml`. `.env.example` lists the few things you may set.

## Sidecar tests

```sh
cd scos/sidecar && pnpm install --frozen-lockfile && pnpm test && pnpm typecheck
```
