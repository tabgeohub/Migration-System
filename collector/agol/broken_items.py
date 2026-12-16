"""Which items do not open: dead services, broken maps and apps, retired builders.

A service is asked for its JSON. A web map is opened and every layer is checked.
An app is opened and the maps, layers, and services inside it are checked.
Files stored in ArcGIS Online are not checked. The login token is sent only to Esri hosts.
"""

import requests
import time

def probe_url(url, token=None, timeout=10):
    """
    Ask a URL for its JSON (url?f=json) and describe what came back.
    It does NOT decide if the URL is broken, it only reports facts.

    url     -> the service URL to test
    token   -> optional login token (needed later for private services of our org)
    timeout -> how many seconds to wait before giving up

    Returns a dict with the same keys every time.
    """
    # 1. The report: every field starts as None/False, we fill what we learn
    report = {
        "url": url,
        "status_code": None,   # HTTP code from the server: 200 OK, 404 not found, 500 error...
        "content_type": None,  # what the server says it sent: JSON, HTML...
        "size": None,          # body size in bytes (0 = empty)
        "is_json": False,      # True if the body could be read as JSON
        "json_error": None,    # the "error" part inside the JSON, if any
        "error": None,         # failures before any answer: timeout, no connection...
        "seconds": None,       # how long the request took
    }

    # 2. Ask for JSON. Add the token only if we were given one
    params = {"f": "json"}
    if token:
        params["token"] = token

    start = time.time()

    # 3. Send the request and catch every way it can fail
    try:
        response = requests.get(url, params=params, timeout=timeout)

    except requests.exceptions.Timeout:
        report["error"] = "timeout"                 # server too slow / not answering
    except requests.exceptions.SSLError:
        report["error"] = "ssl certificate error"   # bad certificate, browsers block it
    except requests.exceptions.ConnectionError:
        report["error"] = "connection failed"       # server down or host doesn't exist
    except requests.exceptions.RequestException as e:
        report["error"] = f"request failed ({type(e).__name__})"   # anything else

    else:
        # 4. We got an answer -> write down what it looks like
        report["status_code"] = response.status_code
        report["content_type"] = response.headers.get("Content-Type")
        report["size"] = len(response.content)

        # 5. Try reading the body as JSON
        try:
            data = response.json()
            report["is_json"] = True
            # The 200 trap: "success" code, but an error inside the JSON
            if isinstance(data, dict) and "error" in data:
                report["json_error"] = data["error"]
        except ValueError:
            pass   # empty or HTML body -> is_json stays False

    report["seconds"] = round(time.time() - start, 2)
    return report

from urllib.parse import urlsplit
import time

def is_esri_hosted_url(url):
    """
    True if the URL is on Esri's own servers (*.arcgis.com or *.arcgisonline.com).
    Our token is only ever sent to these, never to external servers.
    """
    if not url:
        return False
    host = (urlsplit(url).hostname or "").lower()
    return (host == "arcgis.com" or host.endswith(".arcgis.com")
            or host.endswith(".arcgisonline.com"))


# Error codes that mean "you need to log in / you're not allowed", not "the service is dead"
ACCESS_ERROR_CODES = {401, 403, 498, 499}


def check_service(url, gis=None, timeout=10):
    """
    Decide if a service URL is ok, broken, restricted, or unknown.

    url     -> the service URL
    gis     -> our GIS connection (our token is sent ONLY to Esri's own servers)
    timeout -> seconds before giving up

    Returns a dict:
        {"status": "ok" | "broken" | "restricted" | "unknown",
         "reason": text explaining why (None when ok),
         "report": the full probe_url report, for debugging}
    """
    # 1. Send our token only to Esri's own servers (never to external ones)
    token = None
    if gis is not None and is_esri_hosted_url(url):
        token = gis._con.token

    # 2. Get the facts
    report = probe_url(url, token=token, timeout=timeout)

    # 2b. Some public Esri servers (e.g. utility.arcgisonline.com) don't recognize our token
    #     and answer 498 "Invalid Token", but work fine without one -> try again without it
    json_error = report["json_error"]
    if token and isinstance(json_error, dict) and json_error.get("code") == 498:
        token = None
        report = probe_url(url, token=None, timeout=timeout)

    # 2c. Timeout or no connection can be a temporary hiccup -> wait a bit and try once more
    if report["error"] in ("timeout", "connection failed"):
        time.sleep(2)
        report = probe_url(url, token=token, timeout=timeout)

    def result(status, reason=None):
        return {"status": status, "reason": reason, "report": report}

    # 3. No answer at all from the server
    if report["error"] == "timeout":
        return result("broken", f"server did not respond within {timeout}s")
    if report["error"] == "connection failed":
        return result("broken", "server unreachable")
    if report["error"] == "ssl certificate error":
        return result("broken", "invalid SSL certificate (browsers block it)")
    if report["error"]:
        return result("broken", report["error"])

    # 4. An error inside the JSON (the "200 trap")
    if report["json_error"]:
        err = report["json_error"]
        code = err.get("code") if isinstance(err, dict) else None
        message = err.get("message") if isinstance(err, dict) else str(err)

        if code in ACCESS_ERROR_CODES:
            return result("restricted", f"login or permission required ({code}: {message})")
        return result("broken", f"service error ({code}: {message})")

    # 5. HTTP error code with no JSON
    status_code = report["status_code"]
    if status_code in ACCESS_ERROR_CODES:
        return result("restricted", f"access denied (HTTP {status_code})")
    if status_code >= 400:
        return result("broken", f"HTTP {status_code}")

    # 6. The answer is empty or not JSON
    if report["size"] == 0:
        return result("broken", "empty response")
    if not report["is_json"]:
        return result("broken", f"not a service response (got {report['content_type']})")

    # 7. Everything looks healthy
    return result("ok")

import re

def get_item_value(item, key):
    """
    Read a field from an item, whether it's an ArcGIS Item object or a dict.
    Returns None if the field doesn't exist.
    """
    if isinstance(item, dict):
        return item.get(key)
    return getattr(item, key, None)


def get_retirement_status(item):
    """
    Check if an item was built with an ArcGIS app technology that Esri retired.

    Returns:
        "retired"  -> Configurable App or classic Story Map (stopped working Feb 2026)
        "retiring" -> Web AppBuilder app (still works, stops working in 2027)
        None       -> not affected
    """
    # 1. Only classic web apps ("Web Mapping Application") can be retired this way
    if get_item_value(item, "type") != "Web Mapping Application":
        return None

    # 2. No URL -> nothing to check
    url = get_item_value(item, "url")
    if not url:
        return None

    url = url.lower()

    # 3. Apps hosted outside ArcGIS (custom websites) -> we can't tell, skip
    if "arcgis.com" not in url:
        return None

    # 4. Take the folder name after /apps/   e.g. ".../apps/view/index.html" -> "view"
    match = re.search(r"/apps/([^/]+)/", url)
    if match is None:
        return None

    app_folder = match.group(1)

    # 5. Decide based on which app code the item needs
    if app_folder == "instant":
        return None            # Instant Apps: the modern replacement, still alive
    if app_folder == "webappviewer":
        return "retiring"      # Web AppBuilder: stops working in 2027
    return "retired"           # any other /apps/<name>/ = Configurable App or classic Story Map

def get_item_data(item, gis):
    """
    Get an item's JSON data (e.g. a web map's layers).
    Works with ArcGIS Item objects and with DB dicts (fetches the item by its id).
    Returns a dict, or None if it can't be read.
    """
    try:
        if isinstance(item, dict):
            real_item = gis.content.get(item.get("id"))
            if real_item is None:
                return None
            return real_item.get_data()
        return item.get_data()
    except Exception:
        return None


def is_arcgis_service_url(url):
    """True if the URL is an ArcGIS REST URL (answers ?f=json). WMS, KML, CSV... -> False."""
    url = url.lower()
    return "/rest/services" in url or "/sharing/rest" in url


def get_item_cached(item_id, gis, cache):
    """
    Get an item by its id, remembering the result so each id is fetched only once.
    Returns the Item, or None if it doesn't exist / isn't shared with us.
    """
    key = "item:" + item_id
    if key not in cache:
        try:
            cache[key] = gis.content.get(item_id)
        except Exception:
            cache[key] = None
    return cache[key]


def item_exists(item_id, gis, cache):
    """True if an item with this id can be found by us."""
    return get_item_cached(item_id, gis, cache) is not None


# The worst problem decides: broken > unknown > restricted > ok
STATUS_PRIORITY = ["broken", "unknown", "restricted"]


def decide_status(problems):
    """
    Turn a list of problems [(status, reason), ...] into one final result.
    Duplicate reasons are removed, the order is kept.
    """
    statuses = [status for status, reason in problems]
    reasons = list(dict.fromkeys(reason for status, reason in problems))   # remove duplicates

    for status in STATUS_PRIORITY:
        if status in statuses:
            return {"status": status, "reasons": reasons}
    return {"status": "ok", "reasons": []}

def check_layer(layer, gis, cache):
    """
    Check one layer of a web map.
    Returns a list of problems: [(status, reason), ...]   (empty list = layer is fine)
    """
    problems = []
    title = layer.get("title", "untitled layer")

    # 1. Group layer -> check every layer inside it
    if layer.get("layers"):
        for sub_layer in layer["layers"]:
            problems += check_layer(sub_layer, gis, cache)
        return problems

    # 2. The layer comes from an item -> we can't tell deleted from private, so: unknown
    item_id = layer.get("itemId")
    if item_id and not item_exists(item_id, gis, cache):
        problems.append(("unknown", f"layer '{title}': item {item_id} not found (deleted or not shared)"))

    # 3. The layer reads from a URL -> the service must still answer
    url = layer.get("url") or layer.get("styleUrl")   # vector tile layers use "styleUrl"
    if url and is_arcgis_service_url(url):
        if url not in cache:
            cache[url] = check_service(url, gis)
        result = cache[url]
        if result["status"] != "ok":
            problems.append((result["status"], f"layer '{title}' ({url}): {result['reason']}"))

    return problems


def check_webmap(item, gis, cache=None):
    """
    Check a web map: every layer, table, and basemap layer inside it.

    item  -> the web map (ArcGIS Item or DB dict)
    gis   -> our GIS connection
    cache -> dict shared between calls so the same URL/item is never checked twice

    Returns:
        {"status": "ok" | "broken" | "restricted" | "unknown",
         "reasons": [list of texts explaining each problem]}
    """
    if cache is None:
        cache = {}

    # 1. Read the web map's JSON
    data = get_item_data(item, gis)
    if data is None:
        return {"status": "unknown", "reasons": ["could not read the web map's data"]}
    if not data:
        return {"status": "broken", "reasons": ["web map is empty (no data)"]}

    # 2. Collect every layer: operational layers + tables + basemap layers
    layers = []
    layers += data.get("operationalLayers", [])
    layers += data.get("tables", [])
    layers += data.get("baseMap", {}).get("baseMapLayers", [])

    # 3. Check each one, then decide
    problems = []
    for layer in layers:
        problems += check_layer(layer, gis, cache)

    return decide_status(problems)

import json
import re

# A 32-character item id: only 0-9 and a-f
ITEM_ID_PATTERN = re.compile(r"[0-9a-f]{32}")

# Keys whose value is an ITEM id (lowercase). Other keys (like a dashboard's "layerId") are ignored
ITEM_ID_KEYS = {"itemid", "webmap", "webscene", "appid"}

# An ArcGIS service URL inside text: https://.../rest/services/...  (stops at quotes, spaces, ?)
SERVICE_URL_PATTERN = re.compile(r"https?://[^\s\"'?]+/rest/services/[^\s\"'?]+", re.IGNORECASE)

# An embedded app link: .../apps/<something>?...appid=<id>  or  ?...id=<id>   -> captures the id
APP_LINK_ID_PATTERN = re.compile(r"/apps/[^\s\"'<>?]+\?[^\s\"'<>]*?\b(?:appid|id)=([0-9a-f]{32})", re.IGNORECASE)


def find_item_ids(data):
    """
    Walk through a JSON (dicts and lists) and collect item ids,
    ONLY from keys that are known to hold item ids (itemId, webmap, webscene, appid).
    Returns a set of ids.
    """
    ids = set()
    if isinstance(data, dict):
        for key, value in data.items():
            if (key.lower() in ITEM_ID_KEYS and isinstance(value, str)
                    and ITEM_ID_PATTERN.fullmatch(value.lower())):
                ids.add(value.lower())
            else:
                ids |= find_item_ids(value)      # look deeper inside
    elif isinstance(data, list):
        for value in data:
            ids |= find_item_ids(value)
    return ids


def find_service_urls(data):
    """
    Find ArcGIS service URLs written anywhere in a JSON, and clean them.
    - keeps non-English characters as they are (ensure_ascii=False)
    - removes punctuation stuck to the end, e.g. "...FeatureServer)." from human-written text
    - skips templates like ".../tile/{level}/{row}/{col}" (not real addresses)
    Returns a set of URLs.
    """
    urls = set()
    text = json.dumps(data, ensure_ascii=False)
    for url in SERVICE_URL_PATTERN.findall(text):
        url = url.rstrip(".,;:)]}>")
        if "{" not in url:
            urls.add(url)
    return urls


def find_embedded_app_ids(data):
    """
    Find apps embedded by LINK anywhere in a JSON, e.g.
        https://org.maps.arcgis.com/apps/MapJournal/index.html?appid=<id>
        https://org.maps.arcgis.com/apps/webappviewer/index.html?id=<id>
    Returns a set of the item ids taken from those links.
    """
    text = json.dumps(data, ensure_ascii=False)
    return {app_id.lower() for app_id in APP_LINK_ID_PATTERN.findall(text)}


def get_app_data(item, gis):
    """
    Get an app's configuration JSON.
    StoryMaps keep their published content in a resource file called 'published_data.json'.
    Returns a dict, or None if it can't be read.
    """
    if get_item_value(item, "type") == "StoryMap":
        try:
            real_item = gis.content.get(get_item_value(item, "id")) if isinstance(item, dict) else item
            data = real_item.resources.get("published_data.json", try_json=True)
            if isinstance(data, dict):
                return data
        except Exception:
            pass   # no published file -> fall back to the normal data below
    return get_item_data(item, gis)


def check_app(item, gis, cache=None):
    """
    Check an app (Dashboard, StoryMap, Web Experience, Web Mapping Application, Hub...).
    Finds the items and service URLs the app uses and checks them.
    Also finds retired / retiring apps INCLUDED inside it (by item id or by link).
    Does NOT check if the app ITSELF is retired (that's get_retirement_status in check_item).

    Returns:
        {"status": "ok" | "broken" | "restricted" | "unknown" | "not checked",
         "reasons": [problems that decide the status],
         "contains_retirement": "contains retired" | "contains retiring" | None,
         "retirement_reasons": [which retired/retiring apps are included]}
    """
    if cache is None:
        cache = {}

    app_id = (get_item_value(item, "id") or "").lower()

    # 1. StoryMap never published -> it's a draft (work in progress), nothing to check
    keywords = get_item_value(item, "typeKeywords") or []
    if "smstatusdraft" in keywords:
        return {"status": "not checked",
                "reasons": ["draft StoryMap (never published), skipped"]}

    # 2. Read the app's configuration
    data = get_app_data(item, gis)
    if data is None:
        return {"status": "unknown", "reasons": ["could not read the app's data"]}
    if not data:
        return {"status": "broken", "reasons": ["app has no configuration (empty data)"]}

    # 3. Find what the app uses: item ids (from id keys + from embedded app links) and service URLs
    found_ids = find_item_ids(data) | find_embedded_app_ids(data)
    found_ids.discard(app_id)
    found_urls = find_service_urls(data)

    problems = []          # decide the broken status
    retirement_found = []  # (status, reason) for retired/retiring apps included inside

    # 4. Every item the app uses must exist; web maps inside must be healthy;
    #    included classic apps are checked for retirement
    for ref_id in sorted(found_ids):
        ref_item = get_item_cached(ref_id, gis, cache)

        if ref_item is None:
            problems.append(("unknown", f"uses item {ref_id} which was not found (deleted or not shared)"))
            continue

        if ref_item.type == "Web Map":
            key = "webmap:" + ref_id
            if key not in cache:
                cache[key] = check_webmap(ref_item, gis, cache)
            webmap_result = cache[key]
            if webmap_result["status"] != "ok":
                for reason in webmap_result["reasons"]:
                    problems.append((webmap_result["status"], f"web map '{ref_item.title}' -> {reason}"))

        elif ref_item.type == "Web Mapping Application":
            included = get_retirement_status(ref_item)
            if included:
                retirement_found.append((included, f"contains {included} app '{ref_item.title}' ({ref_id})"))

    # 5. Every service URL written directly in the app must answer
    for url in sorted(found_urls):
        if url not in cache:
            cache[url] = check_service(url, gis)
        result = cache[url]
        if result["status"] != "ok":
            problems.append((result["status"], f"uses service {url}: {result['reason']}"))

    # 6. Decide the broken status (from problems only)
    final = decide_status(problems)

    # 7. Add the "contains retired / retiring" info, separately from the broken status
    included_statuses = [status for status, reason in retirement_found]
    if "retired" in included_statuses:
        final["contains_retirement"] = "contains retired"
    elif "retiring" in included_statuses:
        final["contains_retirement"] = "contains retiring"
    else:
        final["contains_retirement"] = None
    final["retirement_reasons"] = [reason for status, reason in retirement_found]

    return final

# Item types that ARE services: their URL answers ?f=json
SERVICE_TYPES = {
    "Feature Service", "Map Service", "Image Service", "Vector Tile Service",
    "Scene Service", "Stream Service", "Geocoding Service", "Geoprocessing Service",
    "Geometry Service", "Network Analysis Service",
}

# Item types that are maps: JSON with layers inside
MAP_TYPES = {"Web Map", "Web Scene"}

# Item types that are apps: configuration that uses other items
APP_TYPES = {
    "Web Mapping Application", "Dashboard", "StoryMap", "Web Experience",
    "Hub Site Application", "Hub Page",
}


def check_item(item, gis, cache=None):
    """
    Check ONE item and return its row for the final table.

    Runs the right checks for the item's type:
        services -> check_service
        maps     -> check_webmap
        apps     -> get_retirement_status, then check_app (skipped if retired)
        others   -> not checked (files and data stored inside ArcGIS Online)

    Returns a dict:
        {"id", "title", "type", "owner", "url",
         "retirement":    "retired" | "retiring" | "contains retired" | "contains retiring" | None,
         "broken_status": "ok" | "broken" | "restricted" | "unknown" | "not checked",
         "reasons":       [list of texts]}
    """
    if cache is None:
        cache = {}

    item_type = get_item_value(item, "type")

    # 1. The row we'll fill: basic info + empty results
    row = {
        "id": get_item_value(item, "id"),
        "title": get_item_value(item, "title"),
        "type": item_type,
        "owner": get_item_value(item, "owner"),
        "url": get_item_value(item, "url"),
        "retirement": None,
        "broken_status": "not checked",
        "reasons": [],
    }

    # 2. Safety net: one strange item must never crash the whole run
    try:

        # 3. Services -> ask the server directly
        if item_type in SERVICE_TYPES:
            url = get_item_value(item, "url")
            if not url:
                row["broken_status"] = "unknown"
                row["reasons"] = ["service item has no URL"]
            else:
                if url not in cache:
                    cache[url] = check_service(url, gis)
                result = cache[url]
                row["broken_status"] = result["status"]
                row["reasons"] = [result["reason"]] if result["reason"] else []

        # 4. Web maps / web scenes -> check every layer inside
        elif item_type in MAP_TYPES:
            result = check_webmap(item, gis, cache)
            row["broken_status"] = result["status"]
            row["reasons"] = result["reasons"]

        # 5. Apps -> retirement first, then the broken check (unless retired)
        elif item_type in APP_TYPES:
            row["retirement"] = get_retirement_status(item)

            if row["retirement"] == "retired":
                row["reasons"] = ["not checked: app is retired (must be rebuilt)"]
            else:
                result = check_app(item, gis, cache)
                row["broken_status"] = result["status"]
                row["reasons"] = result["reasons"] + result.get("retirement_reasons", [])

                # The app itself isn't retired, but it includes a retired/retiring app
                if row["retirement"] is None and result.get("contains_retirement"):
                    row["retirement"] = result["contains_retirement"]

        # 6. Everything else (CSV, PDF, Shapefile, File Geodatabase...) -> nothing that can break
        else:
            row["reasons"] = ["type not checked (content stored inside ArcGIS Online)"]

    except Exception as e:
        row["broken_status"] = "unknown"
        row["reasons"] = [f"check failed: {type(e).__name__}: {e}"]

    return row

from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from datetime import datetime, timedelta, timezone

from agol.connect import log

WORKERS = 8
# Services can die without the item's modified date changing, so a finished
# check is read again the next day. A time budget keeps one collection from
# stopping on the first full pass of a large organization.
BUDGET_S = 15 * 60
RETRY_FAILED = timedelta(days=7)
RECHECK_EVERY = timedelta(hours=20)
CHECKED_TYPES = SERVICE_TYPES | MAP_TYPES | APP_TYPES


def collect(gis, records, cache):
    now = datetime.now(timezone.utc)
    seen = (cache or {}).get("working") or {}
    probe_cache = {}
    done, failed = {}, {}
    due = []
    for row in records:
        item_id = row.get("id")
        if not item_id:
            continue
        if row.get("type") not in CHECKED_TYPES:
            done[item_id] = _stored(check_item(row, gis, probe_cache))
            continue
        if _due(row, seen.get(item_id), now):
            due.append(row)

    deadline = time.monotonic() + BUDGET_S
    stopped = None
    slow_done = 0
    log(f"items not working: {len(due)} due")
    pending = iter(due)
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        running = {}

        def fill():
            while len(running) < WORKERS * 2 and not stopped and time.monotonic() < deadline:
                row = next(pending, None)
                if row is None:
                    return
                running[pool.submit(check_item, row, gis, probe_cache)] = row["id"]

        fill()
        while running:
            finished, _ = wait(running, return_when=FIRST_COMPLETED)
            for future in finished:
                item_id = running.pop(future)
                try:
                    done[item_id] = _stored(future.result())
                    slow_done += 1
                except Exception as exc:
                    failed[item_id] = (str(exc) or type(exc).__name__)[:500]
            if slow_done == 0 and len(failed) >= 40 and not stopped:
                stopped = f"the first {len(failed)} reads all failed ({next(iter(failed.values()))})"
                for future in running:
                    future.cancel()
            processed = slow_done + len(failed)
            if processed and processed % 100 == 0:
                log(f"items not working: {processed}/{len(due)}")
            fill()

    if slow_done == 0 and stopped:
        failed = {}
    elif time.monotonic() >= deadline and slow_done + len(failed) < len(due):
        stopped = f"time budget of {BUDGET_S // 60} minutes reached"
    left = len(due) - slow_done - len(failed)
    log(
        f"items not working: {slow_done} checked, {len(failed)} failed, {max(left, 0)} left for the next collection"
        + (f", stopped: {stopped}" if stopped else "")
    )
    return {"done": done, "failed": failed, "due": len(due), "left": max(left, 0), "stopped": stopped}


def _due(row, prev, now):
    if prev is None:
        return True
    modified_ms, checked_at, ok = prev
    if not ok:
        return now - checked_at > RETRY_FAILED
    if now - checked_at > RECHECK_EVERY:
        return True
    return modified_ms != row.get("modified")


def _stored(row):
    reasons = "; ".join(row.get("reasons") or [])
    return {
        "broken_status": row.get("broken_status") or "unknown",
        "retirement": row.get("retirement"),
        "reasons": reasons[:4000],
    }
