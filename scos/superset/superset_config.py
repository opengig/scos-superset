import base64
import hashlib
import hmac
import json
import os

from flask import abort, request, session
from flask_appbuilder.security.manager import AUTH_REMOTE_USER
from flask_login import current_user, login_user, logout_user

# The salt both halves derive their shared secrets with; it is not the app's id on the platform.
APP_ID = "app_superset"
_BUILTIN_APPS_KEY = os.environ["BUILTIN_APPS_KEY"].encode()


def derive(purpose):
    """The sidecar's `derive` in config.ts: HMAC-SHA256 of `<app id>:derived:<purpose>`, base64url without padding."""
    digest = hmac.new(
        _BUILTIN_APPS_KEY, f"{APP_ID}:derived:{purpose}".encode(), hashlib.sha256
    ).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode()


SECRET_KEY = derive("flask-secret")
_SIGNING_KEY = derive("adapter-sign").encode()
# The platform's Postgres hands out DATABASE_URL as postgresql://; SQLAlchemy wants the driver named.
SQLALCHEMY_DATABASE_URI = os.environ.get("SUPERSET_DATABASE_URL") or os.environ["DATABASE_URL"].replace(
    "postgresql://", "postgresql+psycopg2://", 1
)

AUTH_TYPE = AUTH_REMOTE_USER
AUTH_USER_REGISTRATION = False
PREVENT_UNSAFE_DB_CONNECTIONS = True
ENABLE_PROXY_FIX = True
TALISMAN_ENABLED = False
WTF_CSRF_TIME_LIMIT = None
SESSION_COOKIE_SAMESITE = os.environ.get("SUPERSET_COOKIE_SAMESITE", "Lax")
SESSION_COOKIE_SECURE = os.environ.get("SUPERSET_COOKIE_SECURE") == "1"

REDIS_URL = os.environ.get("SUPERSET_REDIS_URL", "redis://redis:6379/0")

# Row data is never cached: rows are filtered per person in the adapter, which Superset cannot see.
CACHE_CONFIG = {"CACHE_TYPE": "NullCache"}
DATA_CACHE_CONFIG = {"CACHE_TYPE": "NullCache"}
# State (not rows) must be shared by every gunicorn worker, or a filter saved on one is missing on the next.
FILTER_STATE_CACHE_CONFIG = {
    "CACHE_TYPE": "RedisCache",
    "CACHE_REDIS_URL": REDIS_URL,
    "CACHE_KEY_PREFIX": "superset_filter_",
    "CACHE_DEFAULT_TIMEOUT": 600,
}
EXPLORE_FORM_DATA_CACHE_CONFIG = {
    "CACHE_TYPE": "RedisCache",
    "CACHE_REDIS_URL": REDIS_URL,
    "CACHE_KEY_PREFIX": "superset_explore_",
    "CACHE_DEFAULT_TIMEOUT": 600,
}
FEATURE_FLAGS = {
    "DASHBOARD_RBAC": True,
    # Jinja in SQL (filters, macros). Off until the cross-organization check below has
    # been run with it on: set SUPERSET_JINJA=1 to try it.
    "ENABLE_TEMPLATE_PROCESSING": os.environ.get("SUPERSET_JINJA", "0") == "1",
    "ALERT_REPORTS": True,
}

# Look and feel. Colors are the console's (packages/ui theme.css) converted to hex,
# since the theme engine's color math does not take oklch.
_FONT = '"DM Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
THEME_DEFAULT = {
    "algorithm": "default",
    "token": {
        "colorPrimary": "#1c6fd2",
        "colorLink": "#1c6fd2",
        "colorBorder": "#e3e5e9",
        "colorText": "#0a0a0a",
        "borderRadius": 3,
        "fontFamily": _FONT,
    },
}
THEME_DARK = {
    "algorithm": "dark",
    "token": {
        "colorPrimary": "#3c86e4",
        "colorLink": "#3c86e4",
        "colorBgBase": "#0a0a0a",
        "colorBgContainer": "#171717",
        "colorBorder": "#292c2f",
        "borderRadius": 3,
        "fontFamily": _FONT,
    },
}
THEME_SETTINGS = {"enforced": False, "allowSwitching": True, "allowOSPreference": True}

# Per-organization theme (trial). Superset calls a callable THEME_DEFAULT/THEME_DARK on
# every page render (views/utils.get_config_value), while `superset init` seeds them as
# plain dicts, so the theme is a dict that is also callable: as a dict it is the base,
# called it merges the signed-in user's organization's tokens over it. The organization
# is read from the user's role (`<slug> viewers|editors|admins`). SUPERSET_ORG_THEMES is
# JSON: {"<slug>": {"token": {...}, "dark": {...}}}; "dark" falls back to "token". Until it
# is set, two local organizations get hardcoded themes and logos (files in brand/), so the
# per-organization look can be tried in the console.
_LOCAL_TRIAL_THEMES = {
    "heizen_local": {
        "token": {
            "colorPrimary": "#5b4bdb",
            "colorLink": "#5b4bdb",
            "colorBgLayout": "#f4f2ff",
            "borderRadius": 10,
            "fontFamily": '"IBM Plex Sans", sans-serif',
            "fontUrls": ["https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&display=swap"],
            "brandLogoUrl": "/static/assets/brand/heizen_local-logo.svg",
            "brandLogoAlt": "Heizen Local",
            "brandLogoHeight": "28px",
            # Superset 6.1 crashes on boot when brandLogoUrl is set without brandLogoHref.
            "brandLogoHref": "/superset/welcome/",
            "brandAppName": "Heizen Local analytics",
        },
        "dark": {
            "colorPrimary": "#8b7ff0",
            "colorLink": "#8b7ff0",
            "colorBgBase": "#14121f",
            "colorBgContainer": "#1d1a2e",
            "borderRadius": 10,
            "fontFamily": '"IBM Plex Sans", sans-serif',
            "fontUrls": ["https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&display=swap"],
            "brandLogoUrl": "/static/assets/brand/heizen_local-logo.svg",
            "brandLogoAlt": "Heizen Local",
            "brandLogoHeight": "28px",
            # Superset 6.1 crashes on boot when brandLogoUrl is set without brandLogoHref.
            "brandLogoHref": "/superset/welcome/",
            "brandAppName": "Heizen Local analytics",
        },
    },
    "test": {
        "token": {
            "colorPrimary": "#e8590c",
            "colorLink": "#c2410c",
            "colorBgLayout": "#fff7ed",
            "borderRadius": 0,
            "fontFamily": '"Space Grotesk", sans-serif',
            "fontUrls": ["https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700&display=swap"],
            "brandLogoUrl": "/static/assets/brand/test-logo.svg",
            "brandLogoAlt": "Test Org",
            "brandLogoHeight": "28px",
            # Superset 6.1 crashes on boot when brandLogoUrl is set without brandLogoHref.
            "brandLogoHref": "/superset/welcome/",
            "brandAppName": "Test Org dashboards",
        },
        "dark": {
            "colorPrimary": "#fb8c3c",
            "colorLink": "#fb8c3c",
            "colorBgBase": "#1a120b",
            "colorBgContainer": "#24180f",
            "borderRadius": 0,
            "fontFamily": '"Space Grotesk", sans-serif',
            "fontUrls": ["https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700&display=swap"],
            "brandLogoUrl": "/static/assets/brand/test-logo.svg",
            "brandLogoAlt": "Test Org",
            "brandLogoHeight": "28px",
            # Superset 6.1 crashes on boot when brandLogoUrl is set without brandLogoHref.
            "brandLogoHref": "/superset/welcome/",
            "brandAppName": "Test Org dashboards",
        },
    },
}
_ORG_THEMES = json.loads(os.environ.get("SUPERSET_ORG_THEMES") or "null") or _LOCAL_TRIAL_THEMES
_ROLE_SUFFIXES = (" viewers", " editors", " admins")


def _org_of_user():
    from flask import g

    for role in getattr(getattr(g, "user", None), "roles", None) or []:
        for suffix in _ROLE_SUFFIXES:
            if role.name.endswith(suffix):
                return role.name[: -len(suffix)]
    return None


class _OrgTheme(dict):
    def __init__(self, base, mode):
        super().__init__(base)
        self._mode = mode

    def __call__(self):
        theme = dict(self)
        org = _ORG_THEMES.get(_org_of_user() or "", {})
        tokens = org.get(self._mode) or org.get("token") or {}
        if tokens:
            theme["token"] = {**theme.get("token", {}), **tokens}
        return theme


THEME_DEFAULT = _OrgTheme(THEME_DEFAULT, "token")
THEME_DARK = _OrgTheme(THEME_DARK, "dark")
# The Themes screen is instance-wide, and a system theme from it would be merged over
# every organization's tokens.
ENABLE_UI_THEME_ADMINISTRATION = False
# A logo and favicon are served from the image's own static folder: put the files in
# brand/ (see the README) and set these, or leave them for Superset's.
if os.environ.get("SUPERSET_APP_NAME"):
    APP_NAME = os.environ["SUPERSET_APP_NAME"]
if os.environ.get("SUPERSET_LOGO"):
    APP_ICON = os.environ["SUPERSET_LOGO"]
if os.environ.get("SUPERSET_FAVICON"):
    FAVICONS = [{"href": os.environ["SUPERSET_FAVICON"]}]

# SQL Lab's async runs and scheduled reports run in Celery workers.
from celery.schedules import crontab  # noqa: E402
import redis  # noqa: E402
from cachelib.redis import RedisCache  # noqa: E402


class CeleryConfig:
    broker_url = REDIS_URL
    result_backend = REDIS_URL
    imports = ("superset.sql_lab", "superset.tasks.scheduler")
    worker_prefetch_multiplier = 1
    task_acks_late = False
    beat_schedule = {
        "reports.scheduler": {"task": "reports.scheduler", "schedule": crontab(minute="*", hour="*")},
        "reports.prune_log": {"task": "reports.prune_log", "schedule": crontab(minute=10, hour=0)},
    }


CELERY_CONFIG = CeleryConfig
RESULTS_BACKEND = RedisCache(host=redis.Redis.from_url(REDIS_URL), key_prefix="superset_results_")

# A scheduled report runs as the person who owns it (their live session is what lets the adapter
# answer); nobody's query is ever run as another person or as the service.
try:
    from superset.tasks.types import ExecutorType

    ALERT_REPORTS_EXECUTORS = [ExecutorType.OWNER]
except ImportError:
    pass
# Alerts and reports are delivered to the console's bell through the sidecar, and nowhere else
# (superset/heizen/notifications.py in Heizen's Superset): with these two set, the only recipient
# type the API accepts is the Heizen inbox, whose destination is the alert's owners.
# SUPERSET_REPORTS_DRY_RUN=1 keeps it from sending at all.
SIDECAR_URL = os.environ.get("SUPERSET_SIDECAR_URL", "http://sidecar:3031").rstrip("/")
HEIZEN_NOTIFY_URL = f"{SIDECAR_URL}/heizen/alert-notify"
HEIZEN_NOTIFY_SECRET = derive("report-notify")
ALERT_REPORTS_NOTIFICATION_DRY_RUN = os.environ.get("SUPERSET_REPORTS_DRY_RUN", "0") == "1"

MCP_AUTH_ENABLED = True
MCP_JWT_ALGORITHM = "HS256"
MCP_JWT_SECRET = derive("mcp-jwt")
MCP_JWT_ISSUER = "heizen-sidecar"
MCP_JWT_AUDIENCE = "superset-mcp"
MCP_DEV_USERNAME = None
# Where Superset's own workers reach it, and the address shown in links (the sidecar rewrites those to the console).
WEBDRIVER_BASEURL = os.environ.get("SUPERSET_INTERNAL_URL", "http://superset:8088") + "/"
WEBDRIVER_BASEURL_USER_FRIENDLY = os.environ.get("SUPERSET_BASE_URL", "http://superset:8088") + "/"
MCP_CACHE_CONFIG = {"enabled": False}
MCP_TOOL_SEARCH_CONFIG = {"enabled": True}

ROW_LIMIT = 5000
VIZ_ROW_LIMIT = 5000
SQL_MAX_ROW = 9000
DEFAULT_SQLLAB_LIMIT = 1000
SAMPLES_ROW_LIMIT = 1000
NATIVE_FILTER_DEFAULT_ROW_LIMIT = 1000


def _remote_user(app):
    inner = app.wsgi_app

    def wsgi(environ, start_response):
        environ.pop("REMOTE_USER", None)
        name = environ.get("HTTP_X_HEIZEN_USER")
        if name:
            environ["REMOTE_USER"] = name
        return inner(environ, start_response)

    app.wsgi_app = wsgi

    @app.before_request
    def heizen_login():
        if request.path == "/health" or request.path == "/healthcheck":
            return None
        name = request.environ.get("REMOTE_USER")
        if not name:
            # Browsers only arrive through the sidecar, which always names the person. A request with no
            # name but Superset's own signed session is Superset calling itself (a report's CSV fetch).
            if current_user.is_authenticated:
                return None
            abort(401)
        if current_user.is_authenticated and current_user.username == name:
            return None
        user = app.appbuilder.sm.find_user(username=name)
        if user is None or not user.is_active:
            abort(401)
        logout_user()
        session.clear()
        login_user(user)
        return None


def _mcp_identity():
    from fastmcp.server.dependencies import get_access_token
    from superset.mcp_service import auth

    def from_token():
        token = get_access_token()
        name = (getattr(token, "claims", None) or {}).get("sub")
        user = auth.load_user_with_relationships(name) if name else None
        if user is None or not user.is_active:
            raise ValueError("The token names no active Superset user.")
        return user

    auth.get_user_from_request = from_token


def EXTRA_USER_FILTER(query):
    """Owner pickers list only people of the signed-in person's organization."""
    from superset.heizen.orgs import user_filter

    return user_filter(query)


EXTRA_RELATED_QUERY_FILTERS = {"user": EXTRA_USER_FILTER}


def _sign_every_statement():
    """Superset's get_df (an alert's query) mutates each split statement, which the default
    MUTATE_AFTER_SPLIT = False skips, so the query reached the adapter unsigned. Sign whatever
    the mutator left unsigned; a statement already carrying the comment is not touched."""
    from superset.models.core import Database

    original = Database.mutate_sql_based_on_config

    def mutate(self, sql_, is_split=False):
        out = original(self, sql_, is_split=is_split)
        if out.lstrip().startswith("/* heizen user="):
            return out
        return SQL_QUERY_MUTATOR(out)

    Database.mutate_sql_based_on_config = mutate


def FLASK_APP_MUTATOR(app):
    _remote_user(app)
    _sign_every_statement()
    try:
        _mcp_identity()
    except ImportError:
        pass


def SQL_QUERY_MUTATOR(sql, **kwargs):
    from flask import g

    name = getattr(getattr(g, "user", None), "username", None)
    if not name:
        return sql
    sig = hmac.new(_SIGNING_KEY, name.encode(), hashlib.sha256).hexdigest()[:32]
    return f"/* heizen user={name} sig={sig} */\n{sql}"
