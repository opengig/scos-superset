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
import hashlib
import hmac
from types import SimpleNamespace
from unittest.mock import MagicMock

import pandas as pd
import pytest
import requests

from superset.heizen.notifications import HeizenNotification, payload_of, signature
from superset.reports.models import ReportRecipients, ReportRecipientType
from superset.reports.notifications import create_notification
from superset.reports.notifications.base import NotificationContent
from superset.reports.notifications.exceptions import (
    NotificationParamException,
    NotificationUnprocessableException,
)
from superset.utils import json


def header(**extra):
    data = {
        "notification_format": "TEXT",
        "notification_type": "Alert",
        "owners": [SimpleNamespace(username="u-acme")],
        "notification_source": "dashboard",
        "chart_id": None,
        "dashboard_id": 4,
        "slack_channels": None,
        "execution_id": "run-1",
        "report_schedule_id": 7,
    }
    data.update(extra)
    return data


def content(**extra):
    header_extra = extra.pop("header", {})
    return NotificationContent(
        name="Late orders: Overview",
        header_data=header(**header_extra),
        description="Orders past due",
        url="http://localhost:8088/superset/dashboard/4/",
        **extra,
    )


def recipient():
    return ReportRecipients(type=ReportRecipientType.HEIZEN, recipient_config_json="{}")


@pytest.fixture
def configured(app_context):
    from flask import current_app

    current_app.config["HEIZEN_NOTIFY_URL"] = "http://sidecar/heizen/alert"
    current_app.config["HEIZEN_NOTIFY_SECRET"] = "k"
    yield current_app
    current_app.config["HEIZEN_NOTIFY_URL"] = None
    current_app.config["HEIZEN_NOTIFY_SECRET"] = None


def test_the_factory_finds_the_heizen_class() -> None:
    assert isinstance(create_notification(recipient(), content()), HeizenNotification)


def test_payload_names_the_alert_and_its_owners_and_nothing_else() -> None:
    payload = payload_of(content())
    assert payload == {
        "v": 1,
        "event": "alert",
        "report_schedule_id": 7,
        "execution_id": "run-1",
        "name": "Late orders: Overview",
        "kind": "Alert",
        "description": "Orders past due",
        "url": "http://localhost:8088/superset/dashboard/4/",
        "owners": ["u-acme"],
        "error": None,
    }


def test_payload_never_carries_data() -> None:
    payload = payload_of(
        content(
            csv=b"secret,rows",
            pdf=b"%PDF",
            screenshots=[b"png"],
            text="a text with a value 42",
            embedded_data=pd.DataFrame({"a": [1]}),
        )
    )
    assert "secret" not in json.dumps(payload)
    assert "42" not in json.dumps(payload)
    assert payload["error"] is None


def test_a_failure_carries_its_message_cut_short() -> None:
    payload = payload_of(
        content(text="x" * 900, header={"event": "error"}),
    )
    assert payload["event"] == "error"
    assert payload["error"] == "x" * 500


def test_a_report_is_not_an_alert() -> None:
    payload = payload_of(content(header={"notification_type": "Report"}))
    assert payload["event"] == "report"
    assert payload["kind"] == "Report"


def test_signature_is_the_platforms_scheme() -> None:
    mac = hmac.new(b"k", b"100.{}", hashlib.sha256).hexdigest()
    assert signature("k", "{}", 100) == f"t=100,v1={mac}"


def test_send_posts_signed_json(configured) -> None:
    post = MagicMock(return_value=MagicMock(status_code=200))
    HeizenNotification(recipient(), content()).send(post=post)

    (url,), kwargs = post.call_args
    assert url == "http://sidecar/heizen/alert"
    body = kwargs["data"]
    assert json.loads(body)["owners"] == ["u-acme"]
    stamp = kwargs["headers"]["x-heizen-signature"]
    at = int(stamp.split(",")[0].removeprefix("t="))
    assert stamp == signature("k", body, at)
    assert kwargs["headers"]["content-type"] == "application/json"


def test_send_refuses_when_unconfigured(app_context) -> None:
    with pytest.raises(NotificationParamException, match="not configured"):
        HeizenNotification(recipient(), content()).send(post=MagicMock())


def test_send_refuses_an_alert_nobody_owns(configured) -> None:
    post = MagicMock()
    with pytest.raises(NotificationParamException, match="no owner"):
        HeizenNotification(
            recipient(), content(header={"owners": [], "report_schedule_id": None})
        ).send(post=post)
    post.assert_not_called()


@pytest.mark.parametrize("status", [429, 500, 503])
def test_send_retries_what_may_pass(configured, mocker, status) -> None:
    mocker.patch("time.sleep")
    post = MagicMock(return_value=MagicMock(status_code=status))
    with pytest.raises(NotificationUnprocessableException):
        HeizenNotification(recipient(), content()).send(post=post)
    assert post.call_count == 3


def test_send_does_not_retry_a_refusal(configured) -> None:
    post = MagicMock(return_value=MagicMock(status_code=403))
    with pytest.raises(NotificationParamException):
        HeizenNotification(recipient(), content()).send(post=post)
    assert post.call_count == 1


def test_send_reports_a_network_failure(configured, mocker) -> None:
    mocker.patch("time.sleep")
    post = MagicMock(side_effect=requests.exceptions.ConnectionError("down"))
    with pytest.raises(NotificationUnprocessableException, match="down"):
        HeizenNotification(recipient(), content()).send(post=post)


def test_the_factory_refuses_every_other_type_once_the_inbox_is_on(configured) -> None:
    for kind in (
        ReportRecipientType.EMAIL,
        ReportRecipientType.SLACK,
        ReportRecipientType.WEBHOOK,
    ):
        other = ReportRecipients(type=kind, recipient_config_json='{"target": "x"}')
        with pytest.raises(Exception, match="not supported"):
            create_notification(other, content())


def test_the_api_refuses_every_other_type_once_the_inbox_is_on(configured) -> None:
    from marshmallow import ValidationError

    from superset.reports.schemas import ReportRecipientSchema

    schema = ReportRecipientSchema()
    assert schema.load({"type": "Heizen"})["type"] == "Heizen"
    for kind, config in (
        ("Webhook", {"target": "https://evil.example"}),
        ("Email", {"target": "a@b.co"}),
        ("Slack", {"target": "#c"}),
    ):
        with pytest.raises(ValidationError, match="Heizen inbox only"):
            schema.load({"type": kind, "recipient_config_json": config})


def test_other_types_still_work_when_the_inbox_is_off(app_context) -> None:
    from superset.reports.notifications.email import EmailNotification
    from superset.reports.schemas import ReportRecipientSchema

    other = ReportRecipients(
        type=ReportRecipientType.EMAIL, recipient_config_json='{"target": "a@b.co"}'
    )
    assert isinstance(create_notification(other, content()), EmailNotification)
    assert ReportRecipientSchema().load(
        {"type": "Email", "recipient_config_json": {"target": "a@b.co"}}
    )
