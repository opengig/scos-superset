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
"""
Delivers alerts and reports to the Heizen inbox.

A recipient of this type has no destination: the alert's owners are told, in the
platform's own inbox. Only what identifies the alert and a link back to it leaves
Superset, never a row, a file or a screenshot, so someone who may not read the data
cannot receive it; the link opens a page that runs as whoever follows it.
"""

import hashlib
import hmac
import logging
import time
from typing import Any, Callable

import backoff
import requests
from flask import current_app

from superset.reports.models import ReportRecipientType
from superset.reports.notifications.base import BaseNotification, NotificationContent
from superset.reports.notifications.exceptions import (
    NotificationParamException,
    NotificationUnprocessableException,
)
from superset.utils import json

logger = logging.getLogger(__name__)

PAYLOAD_VERSION = 1
ERROR_TEXT_LIMIT = 500
TIMEOUT_SECONDS = 15


def signature(secret: str, body: str, now: int) -> str:
    """``t=<seconds>,v1=<hex>`` over ``<t>.<body>``, as the platform signs its webhooks."""
    mac = hmac.new(secret.encode(), f"{now}.{body}".encode(), hashlib.sha256)
    return f"t={now},v1={mac.hexdigest()}"


def _owner_usernames(content: NotificationContent) -> list[str]:
    """
    The alert's owners. ``header_data["owners"]`` holds user objects at run time although
    it is typed as ids, so ids are looked up from the schedule.
    """
    header = content.header_data or {}
    names: list[str] = []
    for owner in header.get("owners") or []:
        name = getattr(owner, "username", None)
        if name and name not in names:
            names.append(name)
    if names or not header.get("report_schedule_id"):
        return names

    # pylint: disable=import-outside-toplevel
    from superset.daos.report import ReportScheduleDAO

    schedule = ReportScheduleDAO.find_by_id(
        header["report_schedule_id"], skip_base_filter=True
    )
    return [
        owner.username
        for owner in (getattr(schedule, "owners", None) or [])
        if owner.username
    ]


def payload_of(content: NotificationContent) -> dict[str, Any]:
    """What leaves Superset: nothing from ``csv``, ``pdf``, ``screenshots`` or ``embedded_data``."""
    header = content.header_data or {}
    kind = header.get("notification_type") or "Report"
    event = header.get("event") or ("alert" if kind == "Alert" else "report")
    return {
        "v": PAYLOAD_VERSION,
        "event": event,
        "report_schedule_id": header.get("report_schedule_id"),
        "execution_id": header.get("execution_id"),
        "name": content.name,
        "kind": kind,
        "description": content.description or "",
        "url": content.url or "",
        "owners": _owner_usernames(content),
        # Only a failure carries text, and only the failure's own message.
        "error": (content.text or "")[:ERROR_TEXT_LIMIT] if event == "error" else None,
    }


class HeizenNotification(BaseNotification):  # pylint: disable=too-few-public-methods
    """
    Posts the alert's payload, signed, to the platform.
    """

    type = ReportRecipientType.HEIZEN

    @backoff.on_exception(
        backoff.expo, NotificationUnprocessableException, factor=2, base=2, max_tries=3
    )
    def send(self, post: Callable[..., requests.Response] = requests.post) -> None:
        config = current_app.config
        url = config.get("HEIZEN_NOTIFY_URL")
        secret = config.get("HEIZEN_NOTIFY_SECRET")
        if not url or not secret:
            raise NotificationParamException(
                "Delivery to the Heizen inbox is not configured."
            )

        payload = payload_of(self._content)
        if not payload["owners"]:
            raise NotificationParamException("This report has no owner to tell.")

        body = json.dumps(payload)
        try:
            response = post(
                url,
                data=body,
                headers={
                    "content-type": "application/json",
                    "x-heizen-signature": signature(secret, body, int(time.time())),
                },
                timeout=TIMEOUT_SECONDS,
            )
        except requests.exceptions.RequestException as ex:
            raise NotificationUnprocessableException(str(ex)) from ex

        logger.info("Heizen notification sent, status code: %s", response.status_code)
        if response.status_code >= 500 or response.status_code == 429:
            raise NotificationUnprocessableException(
                f"Delivery failed with status code {response.status_code}"
            )
        if response.status_code >= 400:
            raise NotificationParamException(
                f"Delivery refused with status code {response.status_code}"
            )
