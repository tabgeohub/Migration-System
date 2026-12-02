"""Sign in with AGOL_PROFILE, or with AGOL_USERNAME and AGOL_PASSWORD."""

import os
from pathlib import Path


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
        url = portal_base(_setting("AGOL_URL") or "https://www.arcgis.com")
        gis = open_gis(url, username, password)

    if gis.users.me is None:
        raise RuntimeError(
            "Sign-in failed. Set AGOL_PROFILE to a profile saved on this computer, "
            "or leave it empty and set AGOL_USERNAME and AGOL_PASSWORD."
        )
    return gis


# Portal home, sharing, and index pages all sit under the same web adaptor.
def portal_base(url):
    from urllib.parse import urlsplit, urlunsplit

    parts = urlsplit((url or "").strip())
    path = parts.path or ""
    changed = True
    while changed:
        changed = False
        for suffix in ("/index.html", "/sharing/rest/generatetoken", "/sharing/rest", "/sharing", "/home"):
            if path.lower().endswith(suffix):
                path = path[: -len(suffix)]
                changed = True
                break
    return urlunsplit((parts.scheme, parts.netloc, path.rstrip("/"), "", ""))


# The ArcGIS Python API does not use HTTPS_PROXY unless proxy= is passed.
# With a proxy, verify_cert=False still checks the portal certificate unless
# the requests adapter is told to stop.
def open_gis(url, username, password):
    from arcgis.gis import GIS

    verify_cert = os.environ.get("PORTAL_TLS_INSECURE", "").strip().lower() != "true"
    proxy = _proxy()
    if not verify_cert:
        _disable_tls_verification()
    kwargs = {"referer": url, "verify_cert": verify_cert}
    if proxy:
        kwargs["proxy"] = proxy
        log(f"portal requests go through {_proxy_label(proxy['https'])}")
    try:
        return GIS(url, username, password, **kwargs)
    except TypeError:
        kwargs.pop("proxy", None)
        gis = GIS(url, username, password, **kwargs)
        _install_proxy(gis, proxy)
        return gis


def _proxy():
    https = _setting("HTTPS_PROXY") or _setting("https_proxy")
    http = _setting("HTTP_PROXY") or _setting("http_proxy")
    chosen = https or http
    if not chosen:
        return None
    return {"http": http or chosen, "https": https or chosen}


def _proxy_label(url):
    from urllib.parse import urlsplit

    parts = urlsplit(url)
    if not parts.hostname:
        return "the configured proxy"
    return parts.hostname if parts.port is None else f"{parts.hostname}:{parts.port}"


def _install_proxy(gis, proxy):
    if not proxy:
        return
    con = getattr(gis, "_con", None)
    session = getattr(con, "_session", None) if con is not None else None
    if session is not None:
        session.proxies.update(proxy)


def _disable_tls_verification():
    import ssl

    from requests.adapters import HTTPAdapter

    ssl._create_default_https_context = ssl._create_unverified_context
    try:
        import urllib3

        urllib3.disable_warnings()
    except Exception:
        pass
    if getattr(HTTPAdapter, "_portal_tls_patched", False):
        return

    original = HTTPAdapter.cert_verify

    def cert_verify(self, conn, url, verify, cert):
        return original(self, conn, url, False, cert)

    HTTPAdapter.cert_verify = cert_verify
    HTTPAdapter._portal_tls_patched = True


# Sign in with credentials passed in by the console, not read from .env.
def connect_with(url, username, password):
    import warnings

    warnings.filterwarnings("ignore")

    portal = portal_base(url)
    # The API's default referer is the string "http". Portal for ArcGIS turns that
    # into a 502 from the web adaptor; ArcGIS Online accepts it.
    gis = open_gis(portal, username, password)
    if gis.users.me is None:
        raise RuntimeError("Sign-in failed for this portal.")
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
