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

"""Which Superset users belong to the same Heizen organization as someone.

Provisioning names each organization's three roles ``<slug> admins``, ``<slug> editors`` and
``<slug> viewers``; a person belongs to an organization by holding one of them.
"""

from __future__ import annotations

from typing import Any

KINDS = ("admins", "editors", "viewers")


def org_slugs(user: Any) -> set[str]:
    names = [role.name for role in getattr(user, "roles", None) or []]
    return {name.rsplit(" ", 1)[0] for name in names if name.endswith(tuple(f" {k}" for k in KINDS))}


def org_role_names(user: Any) -> list[str]:
    return [f"{slug} {kind}" for slug in org_slugs(user) for kind in KINDS]


def user_filter(query: Any) -> Any:
    """Narrow a query over users to the signed-in person's organization (itself when they have none)."""
    from flask import g

    from superset import security_manager as sm

    user = getattr(g, "user", None)
    if user is None:
        return query.filter(False)
    names = org_role_names(user)
    if not names:
        return query.filter(sm.user_model.id == user.id)
    return query.filter(sm.user_model.roles.any(sm.role_model.name.in_(names)))


def member_ids(user: Any, ids: list[int]) -> set[int]:
    """The ids among ``ids`` that belong to ``user``'s organization."""
    from superset import db, security_manager as sm

    if not ids:
        return set()
    rows = user_filter(db.session.query(sm.user_model.id)).filter(sm.user_model.id.in_(ids))
    return {row[0] for row in rows}
