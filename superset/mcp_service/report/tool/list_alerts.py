# Licensed to the Apache Software Foundation (ASF) under one
# or more contributor license agreements.  See the NOTICE file
# distributed with this work for additional information
# regarding copyright ownership.  The ASF licenses this file
# to you under the Apache License, Version 2.0 (the
# "License"); you may not use this file except in compliance
# with the License.  You may obtain a copy of the License at
#
#   http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing,
# software distributed under the License is distributed on an
# "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
# KIND, either express or implied.  See the License for the
# specific language governing permissions and limitations
# under the License.

"""MCP tool: list_alerts

The alerts of the caller's organization, so an agent can find the one to change or delete.
"""

import json
import logging

from fastmcp import Context
from superset_core.mcp.decorators import tool, ToolAnnotations

from superset.mcp_service.report.schemas import (
    AlertSummary,
    ListAlertsRequest,
    ListAlertsResponse,
)

logger = logging.getLogger(__name__)


@tool(
    tags=["core"],
    class_permission_name="ReportSchedule",
    method_permission_name="read",
    description="List the alerts of your organization: condition, schedule, state and owners.",
    annotations=ToolAnnotations(title="List alerts", readOnlyHint=True, destructiveHint=False),
)
def list_alerts(request: ListAlertsRequest, ctx: Context) -> ListAlertsResponse:
    from superset import db, security_manager as sm
    from superset.heizen.orgs import user_filter
    from superset.reports.models import ReportSchedule, ReportScheduleType

    people = user_filter(db.session.query(sm.user_model.id)).subquery()
    query = db.session.query(ReportSchedule).filter(
        ReportSchedule.type == ReportScheduleType.ALERT,
        ReportSchedule.owners.any(sm.user_model.id.in_(db.session.query(people.c.id))),
    )
    if request.search:
        query = query.filter(ReportSchedule.name.ilike(f"%{request.search}%"))
    if request.active is not None:
        query = query.filter(ReportSchedule.active == request.active)
    rows = query.order_by(ReportSchedule.id.desc()).limit(request.limit).all()
    return ListAlertsResponse(alerts=[_summary(row) for row in rows], count=len(rows))


def _summary(alert) -> AlertSummary:
    try:
        config = json.loads(alert.validator_config_json or "{}")
    except ValueError:
        config = {}
    operator = "not null" if alert.validator_type == "not null" else config.get("op")
    return AlertSummary(
        alert_id=alert.id,
        name=alert.name,
        description=alert.description,
        database_id=alert.database_id,
        sql=alert.sql,
        operator=operator,
        threshold=config.get("threshold"),
        crontab=alert.crontab,
        timezone=alert.timezone,
        grace_period_minutes=(alert.grace_period or 0) // 60,
        chart_id=alert.chart_id,
        dashboard_id=alert.dashboard_id,
        active=bool(alert.active),
        last_state=alert.last_state,
        last_eval=alert.last_eval_dttm.isoformat() if alert.last_eval_dttm else None,
        owners=[owner.username for owner in alert.owners],
    )
