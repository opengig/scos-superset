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

"""Request and response models for the alert tools."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class CreateAlertRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=150, description="The alert's name; shown in the inbox.")
    description: str | None = Field(None, description="Said in the notification body.")
    database_id: int = Field(..., description="The database the SQL runs on (list_databases).")
    sql: str = Field(
        ...,
        description="A query returning one row and one column; its value is compared with the threshold.",
    )
    operator: Literal[">", "<", ">=", "<=", "==", "!=", "not null"] = Field(
        ">", description="How the value is compared with the threshold; 'not null' fires on any value."
    )
    threshold: float | None = Field(None, description="Required unless operator is 'not null'.")
    crontab: str = Field(..., description="When it is checked, as cron (for example '0 9 * * *').")
    timezone: str = Field("UTC", description="The cron's timezone, as an IANA name.")
    grace_period_minutes: int = Field(
        240,
        ge=1,
        description="After it fires, the alert is quiet this long even if the condition still holds.",
    )
    chart_id: int | None = Field(None, description="The chart the notification links to.")
    dashboard_id: int | None = Field(None, description="The dashboard the notification links to.")
    owner_ids: list[int] | None = Field(
        None,
        description=(
            "People told when it fires, from your own organization only (the caller when left out). "
            "They are told in the Heizen inbox; there is no other destination."
        ),
    )
    active: bool = True


class CreateAlertResponse(BaseModel):
    alert_id: int | None = None
    name: str | None = None
    url: str | None = None
    owners: list[str] = Field(default_factory=list)
    error: str | None = None
