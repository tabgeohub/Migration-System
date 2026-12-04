"""Sign in with AGOL_PROFILE, or with AGOL_USERNAME and AGOL_PASSWORD."""

import os
from pathlib import Path


class ArcGISAuthenticationError(RuntimeError):
    """The portal rejected the supplied ArcGIS credentials."""


# Read .env into the environment when those keys are not already set.
def _load_env():
    env_path = Path(__file__).resolve().parents[1] / ".env"
    if not env_path.is_file():
        return
    for line in env_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


# Return one env value, or None when it is blank.
def _setting(name):
    return os.environ.get(name, "").strip() or None


# Portal address the token is issued for. A bare "http" referer makes Enterprise return 502.
def _portal_base(url):
    from urllib.parse import urlsplit, urlunsplit

    parts = urlsplit((url or "").strip())
    path = parts.path or ""
    for suffix in (
        "/sharing/rest/generatetoken",
        "/sharing/rest",
        "/sharing",
        "/home",
        "/index.html",
    ):
        if path.lower().endswith(suffix):
            path = path[: -len(suffix)]
    return urlunsplit((parts.scheme, parts.netloc, path.rstrip("/"), "", ""))


# The same proxy URL for both keys. The ArcGIS client does not read HTTPS_PROXY itself.
def _proxy_map():
    http_proxy = _setting("HTTP_PROXY") or _setting("http_proxy")
    https_proxy = _setting("HTTPS_PROXY") or _setting("https_proxy")
    http_proxy = http_proxy or https_proxy
    https_proxy = https_proxy or http_proxy
    if not http_proxy and not https_proxy:
        return None
    return {"http": http_proxy, "https": https_proxy}


# Keep the portal referer on the token call, and skip certificate checks when asked.
def _prepare_portal_transport(base):
    import requests
    from requests.adapters import HTTPAdapter

    if (_setting("PORTAL_TLS_INSECURE") or "").lower() == "true":
        def cert_verify(self, conn, url, verify, cert):
            conn.cert_reqs = "CERT_NONE"
            conn.ca_certs = None

        HTTPAdapter.cert_verify = cert_verify

    if getattr(requests.Session.request, "_portal_referer", False):
        return
    original = requests.Session.request

    def request(self, method, url, **kwargs):
        headers = dict(kwargs.get("headers") or {})
        headers.setdefault("Referer", base)
        kwargs["headers"] = headers
        data = kwargs.get("data")
        if isinstance(data, dict) and "generatetoken" in str(url).lower():
            data = dict(data)
            data["client"] = "referer"
            data["referer"] = base
            kwargs["data"] = data
        return original(self, method, url, **kwargs)

    request._portal_referer = True
    requests.Session.request = request


# Sign in through the same proxy and certificate settings as the API.
def _open_gis(url, username, password):
    import inspect
    import warnings

    warnings.filterwarnings("ignore")
    from arcgis.gis import GIS

    base = _portal_base(url)
    _prepare_portal_transport(base)
    kwargs = {}
    parameters = inspect.signature(GIS.__init__).parameters
    if "verify_cert" in parameters:
        kwargs["verify_cert"] = (_setting("PORTAL_TLS_INSECURE") or "").lower() != "true"
    proxy = _proxy_map()
    if proxy and "proxy" in parameters:
        kwargs["proxy"] = proxy
    if "referer" in parameters:
        kwargs["referer"] = base
    gis = GIS(url, username, password, **kwargs)
    connection = getattr(gis, "_con", None)
    if connection is not None:
        try:
            connection._referer = base
        except Exception:
            pass
        session = getattr(connection, "_session", None)
        if session is not None:
            session.headers["Referer"] = base
    return gis


# Sign in with the saved profile, or with a username and password.
def connect():
    _load_env()
    import warnings

    warnings.filterwarnings("ignore")
    from arcgis.gis import GIS

    profile = _setting("AGOL_PROFILE")
    if profile:
        gis = GIS(profile=profile)
    else:
        username = _setting("AGOL_USERNAME")
        password = _setting("AGOL_PASSWORD")
        if not username or not password:
            raise RuntimeError("Set AGOL_PROFILE, or AGOL_USERNAME and AGOL_PASSWORD, in .env")
        url = _setting("AGOL_URL") or "https://www.arcgis.com"
        gis = _open_gis(url, username, password)

    if gis.users.me is None:
        raise RuntimeError(
            "Sign-in failed. Set AGOL_PROFILE to a profile saved on this computer, "
            "or leave it empty and set AGOL_USERNAME and AGOL_PASSWORD."
        )
    return gis


# Sign in with credentials passed in by the console, not read from .env.
def connect_with(url, username, password):
    import warnings

    warnings.filterwarnings("ignore")
    from arcgis.auth._error import ArcGISLoginError

    try:
        gis = _open_gis(url, username, password)
    except ArcGISLoginError as exc:
        raise ArcGISAuthenticationError("Sign-in failed for this portal.") from exc
    except ValueError as exc:
        message = str(exc).lower()
        if "invalid username or password" in message or "too many invalid attempts" in message:
            raise ArcGISAuthenticationError("Sign-in failed for this portal.") from exc
        raise

    if gis.users.me is None:
        raise ArcGISAuthenticationError("Sign-in failed for this portal.")
    return gis


# Progress line for the run log (stderr goes to collector/logs/<run id>.log).
def log(message):
    import sys
    from datetime import datetime

    print(f"{datetime.now():%H:%M:%S} {message}", file=sys.stderr, flush=True)


# Run a call and return the error text instead of stopping the report.
def safely(fn):
    try:
        return fn()
    except Exception as exc:
        return str(exc)
