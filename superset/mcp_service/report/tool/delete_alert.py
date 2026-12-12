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

"""MCP tool: delete_alert

Deletes an alert of the caller's organization, with its execution log.
"""

import logging

from fastmcp import Context
from superset_core.mcp.decorators import tool, ToolAnnotations

from superset.mcp_service.report.schemas import DeleteAlertRequest, DeleteAlertResponse
from superset.mcp_service.report.tool._shared import find_alert, reason

logger = logging.getLogger(__name__)


@tool(
    tags=["mutate"],
    class_permission_name="ReportSchedule",
    method_permission_name="write",
    description="Delete an alert of your organization and its execution history. This cannot be undone.",
    annotations=ToolAnnotations(title="Delete alert", readOnlyHint=False, destructiveHint=True),
)
def delete_alert(request: DeleteAlertRequest, ctx: Context) -> DeleteAlertResponse:
    from superset import db
    from superset.commands.exceptions import CommandException
    from superset.commands.report.delete import DeleteReportScheduleCommand

    alert = find_alert(request.alert_id)
    if alert is None:
        return DeleteAlertResponse(error=f"No alert {request.alert_id} in your organization.")
    try:
        DeleteReportScheduleCommand([alert.id]).run()
    except CommandException as ex:
        db.session.rollback()
        return DeleteAlertResponse(alert_id=request.alert_id, error=reason(ex))
    return DeleteAlertResponse(alert_id=request.alert_id, deleted=True)
