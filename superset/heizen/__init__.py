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
Heizen's own code in this distribution of Superset.

Everything the platform needs lives under this package so that an upgrade of Superset
touches as few of its files as possible. The upstream files that call into it are listed
in ``HEIZEN.md`` at the root of the repository.
"""

from flask import current_app


def delivery_enabled() -> bool:
    """Whether alerts and reports are delivered to the Heizen inbox, and nowhere else."""
    config = current_app.config
    return bool(config.get("HEIZEN_NOTIFY_URL") and config.get("HEIZEN_NOTIFY_SECRET"))
