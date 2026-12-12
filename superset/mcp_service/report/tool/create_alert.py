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

"""MCP tool: create_alert

Creates an alert that tells its owners in the Heizen inbox. The destination is not an input:
with Heizen delivery on, the API refuses every other recipient type, so this tool fixes it.
"""


import logging

from fastmcp import Context
from flask import g
from superset_core.mcp.decorators import tool, ToolAnnotations

from superset.heizen import delivery_enabled
from superset.heizen.orgs import member_ids
from superset.mcp_service.report.schemas import CreateAlertRequest, CreateAlertResponse
from superset.mcp_service.utils.url_utils import get_superset_base_url

logger = logging.getLogger(__name__)


@tool(
    tags=["mutate"],
    class_permission_name="ReportSchedule",
    method_permission_name="write",
    annotations=ToolAnnotations(
        title="Create alert",
        readOnlyHint=False,
        destructiveHint=False,
    ),
)
def create_alert(request: CreateAlertRequest, ctx: Context) -> CreateAlertResponse:
    """Create an alert that notifies its owners in the Heizen inbox.

    The SQL runs on a schedule as the alert's owner; when its value meets the condition the
    owners get one notification linking to the chart or dashboard, then the alert stays quiet
    for the grace period. The notification carries no data. Owners must be people of your own
    organization; the caller is always one of them.
    """
    from superset import db
    from superset.commands.exceptions import CommandException
    from superset.commands.report.create import CreateReportScheduleCommand
    from superset.reports.models import (
        ReportCreationMethod,
        ReportDataFormat,
        ReportRecipientType,
        ReportScheduleType,
        ReportScheduleValidatorType,
    )

    if not delivery_enabled():
        return CreateAlertResponse(error="Heizen delivery is not configured on this Superset.")

    if (request.chart_id is None) == (request.dashboard_id is None):
        return CreateAlertResponse(
            error="Give exactly one of chart_id and dashboard_id: the notification links to it."
        )
    if request.operator != "not null" and request.threshold is None:
        return CreateAlertResponse(error="threshold is required unless operator is 'not null'.")

    wanted = list(dict.fromkeys([g.user.id, *(request.owner_ids or [])]))
    allowed = member_ids(g.user, wanted)
    outside = [i for i in wanted if i not in allowed]
    if outside:
        return CreateAlertResponse(
            error=f"Owners must belong to your organization; not found there: {outside}"
        )

    validator = (
        {"validator_type": ReportScheduleValidatorType.NOT_NULL, "validator_config_json": {}}
        if request.operator == "not null"
        else {
            "validator_type": ReportScheduleValidatorType.OPERATOR,
            "validator_config_json": {"op": request.operator, "threshold": request.threshold},
        }
    )
    data = {
        "type": ReportScheduleType.ALERT,
        "name": request.name,
        "description": request.description or "",
        "crontab": request.crontab,
        "timezone": request.timezone,
        "sql": request.sql,
        "database": request.database_id,
        "chart": request.chart_id,
        "dashboard": request.dashboard_id,
        "owners": wanted,
        "grace_period": request.grace_period_minutes * 60,
        "active": request.active,
        "creation_method": ReportCreationMethod.ALERTS_REPORTS,
        "report_format": ReportDataFormat.PNG,
        "recipients": [{"type": ReportRecipientType.HEIZEN, "recipient_config_json": {}}],
        **validator,
    }
    try:
        alert = CreateReportScheduleCommand(data).run()
    except CommandException as ex:
        db.session.rollback()
        return CreateAlertResponse(error=_reason(ex))
    return CreateAlertResponse(
        alert_id=alert.id,
        name=alert.name,
        url=f"{get_superset_base_url()}/alert/list/",
        owners=[owner.username for owner in alert.owners],
    )


def _reason(ex: Exception) -> str:
    messages = getattr(ex, "normalized_messages", None)
    return str(messages() if callable(messages) else ex) or "The alert could not be created."
