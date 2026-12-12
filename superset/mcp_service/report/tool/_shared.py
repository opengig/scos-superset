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

"""Helpers the alert tools share."""

def reason(ex: Exception) -> str:
    messages = getattr(ex, "normalized_messages", None)
    found = messages() if callable(messages) else ex
    if isinstance(found, dict):
        found = "; ".join(f"{key}: {value}" for key, value in found.items())
    return str(found) or "The request could not be completed."


def find_alert(alert_id: int):
    """The alert if it is one of the caller's organization's alerts, else None."""
    from flask import g

    from superset import db
    from superset.heizen.orgs import member_ids
    from superset.reports.models import ReportSchedule, ReportScheduleType

    alert = db.session.get(ReportSchedule, alert_id)
    if alert is None or alert.type != ReportScheduleType.ALERT:
        return None
    if not member_ids(g.user, [owner.id for owner in alert.owners]):
        return None
    return alert
