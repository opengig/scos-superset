# Heizen's build of Superset

Branch `heizen/6.1`, from the `6.1.0` tag. Heizen's own code lives in `superset/heizen/` and
`tests/unit_tests/reports/notifications/heizen_tests.py`; this file lists every **upstream** file
that is edited, so an upgrade knows where to look. Keep each edit to a few lines and add it here.

## Alerts and reports: the Heizen inbox

Delivery is on when `HEIZEN_NOTIFY_URL` and `HEIZEN_NOTIFY_SECRET` are set (`superset.heizen.delivery_enabled`).

| File | Edit |
|---|---|
| `superset/reports/models.py` | `ReportRecipientType.HEIZEN` |
| `superset/reports/notifications/__init__.py` | imports `superset.heizen.notifications` (registers the class); `create_notification` refuses any other type while delivery is on |
| `superset/reports/schemas.py` | `ReportRecipientSchema.validate_heizen_only`: the API accepts only the inbox while delivery is on |
| `superset/commands/report/execute.py` | `_get_log_data` adds `report_schedule_id`; `send_error` tells the inbox (event `error`) instead of building owner emails; while delivery is on nothing is rendered or attached and the name is the alert's own |
| `superset/commands/report/create.py` | reports made from a chart or dashboard get the inbox recipient |
| `superset/utils/core.py` | `HeaderDataType` gains `report_schedule_id`, `event` |
| `superset/views/base.py` | the notification methods sent to the browser are only the inbox |
| `superset/config.py` | `HEIZEN_NOTIFY_URL`, `HEIZEN_NOTIFY_SECRET` |
| `superset-frontend/src/features/alerts/types.ts` | `NotificationMethodOption.Heizen` |
| `superset-frontend/src/features/alerts/components/NotificationMethod.tsx` | offers the inbox, labelled, with no recipients field |
| `superset-frontend/src/features/alerts/components/RecipientIcon.tsx` | a bell for the inbox |
| `superset-frontend/src/features/alerts/AlertReportModal.tsx` | saves an inbox recipient with no target, defaults to the first allowed method |

## MCP

| File | Edit |
|---|---|
| `superset/mcp_service/app.py` | imports the alert tools from `superset/mcp_service/report/` (new): `create_alert` (whose only recipient is the inbox), `list_alerts`, `update_alert` and `delete_alert`. All of them are limited to the caller's organization (`superset/heizen/orgs.py`): owners must belong to it, and an alert none of whose owners do is not found |

`superset/heizen/orgs.py` also feeds `EXTRA_RELATED_QUERY_FILTERS["user"]` (set in the deployment's `superset_config.py`), so the owner pickers list only the caller's organization.

## Build and deployment

| File | Edit |
|---|---|
| `Dockerfile` | a last stage, `heizen`, copying `scos/superset/*` (our config, brand, entrypoint) onto `lean` |
| `heizen-apps.json` (new) | the Apps Platform's build settings; the app itself is in `scos/` (see `scos/README.md`) |
