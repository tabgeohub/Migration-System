"""Find items by URL.

A search matches from the start of an item URL. Typing more narrows the results.
A word from the middle of a URL does not match. A longer pasted URL, such as a
layer ending in /0, still finds the service it belongs to.
"""

from urllib.parse import parse_qsl, urlencode, urlsplit


def normalize_url(url):
    """Return a URL cleaned for comparison, or None when it is not a URL."""
    if not url:
        return None
    url = str(url).strip().lower()
    if not url:
        return None
    parts = urlsplit(url)
    if not parts.netloc:
        parts = urlsplit("https://" + url)
    if not parts.netloc:
        return None
    path = parts.path.rstrip("/")
    params = [(key, value) for key, value in parse_qsl(parts.query) if key not in ("token", "f")]
    params.sort()
    result = parts.netloc + path
    if params:
        result += "?" + urlencode(params)
    return result


def _is_start_of(short_url, long_url):
    if not long_url.startswith(short_url):
        return False
    rest = long_url[len(short_url):]
    return rest == "" or rest[0] in "/?"


def match_type(search, item_url):
    """exact, partial, or None. Both values must already be normalized."""
    if search is None or item_url is None:
        return None
    if search == item_url:
        return "exact"
    if item_url.startswith(search):
        return "partial"
    if _is_start_of(item_url, search):
        return "partial"
    return None


def search_items_by_url(items, search_url, url_of=None):
    """Return {"match": "exact"|"partial"|None, "items": [...]}."""
    search = normalize_url(search_url)
    if search is None:
        return {"match": None, "items": []}
    exact, partial = [], []
    for item in items:
        raw = url_of(item) if url_of else (item.get("url") if isinstance(item, dict) else getattr(item, "url", None))
        kind = match_type(search, normalize_url(raw))
        if kind == "exact":
            exact.append(item)
        elif kind == "partial":
            partial.append(item)
    if exact:
        return {"match": "exact", "items": exact}
    if partial:
        return {"match": "partial", "items": partial}
    return {"match": None, "items": []}
