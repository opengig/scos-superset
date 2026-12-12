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

"""MCP tool: update_alert

Changes an alert of the caller's organization. Only the fields given change.
"""

import json
import logging

from fastmcp import Context
from flask import g
from superset_core.mcp.decorators import tool, ToolAnnotations

from superset.heizen.orgs import member_ids
from superset.mcp_service.report.schemas import UpdateAlertRequest, UpdateAlertResponse
from superset.mcp_service.report.tool._shared import find_alert, reason
from superset.mcp_service.utils.url_utils import get_superset_base_url

logger = logging.getLogger(__name__)


@tool(
    tags=["mutate"],
    class_permission_name="ReportSchedule",
    method_permission_name="write",
    description=(
        "Change an alert of your organization: its query, condition, schedule, grace period, "
        "link, owners, or pause and resume it. Only the fields you give change."
    ),
    annotations=ToolAnnotations(title="Update alert", readOnlyHint=False, destructiveHint=False),
)
def update_alert(request: UpdateAlertRequest, ctx: Context) -> UpdateAlertResponse:
    from superset import db
    from superset.commands.exceptions import CommandException
    from superset.commands.report.update import UpdateReportScheduleCommand
    from superset.reports.models import ReportScheduleValidatorType

    alert = find_alert(request.alert_id)
    if alert is None:
        return UpdateAlertResponse(error=f"No alert {request.alert_id} in your organization.")
    if request.chart_id is not None and request.dashboard_id is not None:
        return UpdateAlertResponse(error="Give only one of chart_id and dashboard_id.")

    data: dict = {}
    for field, key in (
        ("name", "name"),
        ("description", "description"),
        ("sql", "sql"),
        ("crontab", "crontab"),
        ("timezone", "timezone"),
        ("database_id", "database"),
        ("active", "active"),
    ):
        value = getattr(request, field)
        if value is not None:
            data[key] = value
    if request.grace_period_minutes is not None:
        data["grace_period"] = request.grace_period_minutes * 60
    if request.chart_id is not None:
        data.update(chart=request.chart_id, dashboard=None)
    if request.dashboard_id is not None:
        data.update(dashboard=request.dashboard_id, chart=None)

    if request.operator is not None or request.threshold is not None:
        try:
            current = json.loads(alert.validator_config_json or "{}")
        except ValueError:
            current = {}
        operator = request.operator or current.get("op")
        threshold = request.threshold if request.threshold is not None else current.get("threshold")
        if operator == "not null":
            data["validator_type"] = ReportScheduleValidatorType.NOT_NULL
            data["validator_config_json"] = {}
        elif operator is None or threshold is None:
            return UpdateAlertResponse(error="operator and threshold are both needed for this condition.")
        else:
            data["validator_type"] = ReportScheduleValidatorType.OPERATOR
            data["validator_config_json"] = {"op": operator, "threshold": threshold}

    if request.owner_ids is not None:
        wanted = list(dict.fromkeys(request.owner_ids))
        if not wanted:
            return UpdateAlertResponse(error="An alert needs at least one owner.")
        outside = [i for i in wanted if i not in member_ids(g.user, wanted)]
        if outside:
            return UpdateAlertResponse(
                error=f"Owners must belong to your organization; not found there: {outside}"
            )
        data["owners"] = wanted

    if not data:
        return UpdateAlertResponse(error="Nothing to change: give at least one field besides alert_id.")
    try:
        updated = UpdateReportScheduleCommand(alert.id, data).run()
    except CommandException as ex:
        db.session.rollback()
        return UpdateAlertResponse(error=reason(ex))
    return UpdateAlertResponse(
        alert_id=updated.id,
        name=updated.name,
        url=f"{get_superset_base_url()}/alert/list/",
        owners=[owner.username for owner in updated.owners],
    )
