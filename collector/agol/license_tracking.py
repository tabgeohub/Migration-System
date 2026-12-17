"""License snapshot, comparison, unused licenses, and totals.

The snapshot is stored as JSON and compared with the previous one on the next
collection. The first collection has users and totals, and no changes yet.
"""

from datetime import datetime, timedelta, timezone

# A license is unused when nobody logged in for this number of days.
UNUSED_AFTER_DAYS = 7

# ArcGIS codes for the ArcGIS Pro level. Everything else inside Pro is an extension.
PRO_LEVELS = {
    "desktopBasicN": "Basic",
    "desktopStdN": "Standard",
    "desktopAdvN": "Advanced",
}


def to_time(ms):
    """ArcGIS milliseconds to a UTC timestamp. -1 is never; a missing value stays unknown."""
    if ms is None:
        return None
    if isinstance(ms, str):
        return ms
    if ms <= 0:
        return "never"
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).isoformat(timespec="seconds")


def format_error(name, error):
    return f"{name}: {type(error).__name__}: {error}"


def get_admin(gis):
    if gis.admin is None:
        raise PermissionError("This account has no administrator tools")
    return gis.admin


def get_included_licenses(user_type):
    """Codes that come with one user type, mapped to a readable name."""
    included = {}
    things = (user_type.get("apps") or []) + (user_type.get("appBundles") or []) + (user_type.get("extensions") or [])
    for thing in things:
        if thing.get("apps") and thing.get("id"):
            included[thing["id"]] = f"Bundle: {thing.get('title') or thing.get('name')}"
        for app in thing.get("apps") or [thing]:
            for entitlement in app.get("entitlements") or []:
                included[entitlement] = f"{app.get('title')}: {entitlement}"
    return included


def get_user_types(gis):
    user_types = {}
    for user_type in gis.users.license_types:
        user_types[user_type["id"]] = {
            "name": user_type.get("name") or user_type["id"],
            "total": None,
            "included": get_included_licenses(user_type),
        }
    if not user_types:
        raise RuntimeError("ArcGIS returned no user types. ArcGIS Enterprise must be 10.7 or newer")
    return user_types


def get_user_type_totals(gis):
    if gis.properties["isPortal"]:
        rows = get_admin(gis).system.licenses.properties["userTypes"]
        totals = {row["id"]: row["maximumRegisteredMembers"] for row in rows}
    else:
        subscription = gis.subscription_information or {}
        totals = dict(subscription.get("userLicenseTypes") or {})
    if not totals:
        raise RuntimeError("ArcGIS didn't send the totals of the user types")
    return totals


def get_role_names(gis):
    names = {"org_admin": "Administrator", "org_publisher": "Publisher", "org_user": "User"}
    for role in gis.users.roles.all():
        names[role.role_id] = role.name
    return names


def get_user_type_since(previous, username, type_id, created, now):
    old_user = previous["users"].get(username) if previous else None
    if old_user is None or None in (old_user["user_type_id"], type_id):
        return created
    if old_user["user_type_id"] == type_id:
        return old_user["user_type_since"]
    return now


def get_users(gis, user_types, role_names, previous, now, tries=3):
    """Every member, split by user type so the 10,000 search cap does not drop people."""
    last_usernames = None
    users = {}
    total = 0

    for _attempt in range(tries):
        users = {}
        total = 0
        for group in gis.users.counts("user_type", as_df=False):
            total += group["count"]
            found = gis._portal.get_org_users(
                max_users=group["count"] + 1000,
                exclude_system=False,
                user_type=group["key"],
            )
            for user in found:
                username = user["username"]
                type_id = user.get("userLicenseTypeId")
                role_id = user.get("roleId") or user.get("role")
                created = to_time(user.get("created"))
                users[username] = {
                    "full_name": user.get("fullName"),
                    "user_type_id": type_id,
                    "user_type": user_types.get(type_id, {}).get("name", type_id),
                    "user_type_since": get_user_type_since(previous, username, type_id, created, now),
                    "role_id": role_id,
                    "role": role_names.get(role_id, role_id),
                    "disabled": user.get("disabled"),
                    "created": created,
                    "last_login": to_time(user.get("lastLogin")),
                    "apps": {},
                }
        if users and (len(users) >= total or set(users) == last_usernames):
            return users
        last_usernames = set(users)

    raise RuntimeError(f"ArcGIS says there are {total} users, but we got {len(users)}. Please run it again.")


def copy_app_from_previous(app_id, users, previous):
    for username, user in users.items():
        old_user = previous["users"].get(username, {"apps": {}})
        if app_id in old_user["apps"]:
            user["apps"][app_id] = old_user["apps"][app_id]


def was_read(snapshot, app_id, app_type):
    if app_id in snapshot["apps"]:
        return snapshot["apps"][app_id]["ok"]
    return snapshot["lists_ok"][app_type]


def copy_all_from_previous(app_type, apps, users, previous):
    for app_id, app in previous["apps"].items():
        if app["type"] == app_type:
            apps[app_id] = app
            copy_app_from_previous(app_id, users, previous)


def get_first_seen(previous, username, app_id, app_type, entitlement, now):
    if previous is None or not was_read(previous, app_id, app_type):
        return None
    old_user = previous["users"].get(username, {"apps": {}})
    old_entitlements = old_user["apps"].get(app_id, {"entitlements": {}})["entitlements"]
    if entitlement in old_entitlements:
        return old_entitlements[entitlement]
    return now


def add_app_licenses(gis, users, previous, now):
    apps = {}
    problems = []
    try:
        licensed_apps = get_admin(gis).license.all()
        if not licensed_apps:
            raise RuntimeError(
                "ArcGIS returned an empty list. Check that the account is an administrator, "
                "and that the arcgis version isn't 2.4.2"
            )
    except Exception as error:
        problems.append(format_error("List of licensed apps", error))
        if previous is None:
            return apps, False, problems
        copy_all_from_previous("app", apps, users, previous)
        return apps, previous["lists_ok"]["app"], problems

    real_names = {username.lower(): username for username in users}
    for app in licensed_apps:
        app_id = app.properties["listing"]["itemId"]
        name = app.properties["listing"]["title"]
        totals = {}
        provision = app.properties["provision"]
        if "orgEntitlements" in provision and "entitlements" in provision["orgEntitlements"]:
            for entitlement, details in provision["orgEntitlements"]["entitlements"].items():
                totals[entitlement] = details["num"] if "num" in details else None
        if app_id in apps:
            for entitlement, total in totals.items():
                if total is not None:
                    apps[app_id]["totals"][entitlement] = (apps[app_id]["totals"].get(entitlement) or 0) + total
            continue
        try:
            rows = app.all()
        except Exception as error:
            problems.append(format_error(name, error))
            old_app = previous["apps"].get(app_id) if previous else None
            apps[app_id] = {
                "name": name,
                "type": "app",
                "ok": bool(old_app and old_app["ok"]),
                "read_at": old_app["read_at"] if old_app else None,
                "totals": totals,
            }
            if old_app:
                copy_app_from_previous(app_id, users, previous)
            continue
        apps[app_id] = {"name": name, "type": "app", "ok": True, "read_at": now, "totals": totals}
        for row in rows:
            username = real_names.get(row["username"].lower())
            if username is None:
                continue
            users[username]["apps"][app_id] = {
                "last_login": to_time(row.get("lastLogin")),
                "offline": bool(row.get("disconnected")),
                "entitlements": {
                    entitlement: get_first_seen(previous, username, app_id, "app", entitlement, now)
                    for entitlement in row.get("entitlements") or []
                },
            }
    return apps, True, problems


def add_bundles(gis, users, previous, now):
    bundles = {}
    problems = []
    try:
        all_bundles = get_admin(gis).license.bundles
    except Exception as error:
        problems.append(format_error("List of bundles", error))
        if previous is None:
            return bundles, False, problems
        copy_all_from_previous("bundle", bundles, users, previous)
        return bundles, previous["lists_ok"]["bundle"], problems

    real_names = {username.lower(): username for username in users}
    for bundle in all_bundles:
        bundle_id = bundle.properties["appBundleItemId"]
        name = bundle.properties["name"]
        try:
            bundle_users = bundle.users
            if len(bundle_users) >= 10000:
                raise RuntimeError("ArcGIS search stops at 10,000 users, so some users are missing")
        except Exception as error:
            problems.append(format_error(name, error))
            old_bundle = previous["apps"].get(bundle_id) if previous else None
            bundles[bundle_id] = {
                "name": name,
                "type": "bundle",
                "ok": bool(old_bundle and old_bundle["ok"]),
                "read_at": old_bundle["read_at"] if old_bundle else None,
                "totals": {},
            }
            if old_bundle:
                copy_app_from_previous(bundle_id, users, previous)
            continue
        bundles[bundle_id] = {"name": name, "type": "bundle", "ok": True, "read_at": now, "totals": {}}
        for user in bundle_users:
            username = real_names.get(user.username.lower())
            if username is None:
                continue
            users[username]["apps"][bundle_id] = {
                "last_login": None,
                "offline": False,
                "entitlements": {
                    bundle_id: get_first_seen(previous, username, bundle_id, "bundle", bundle_id, now),
                },
            }
    return bundles, True, problems


def get_org_id(gis):
    org_id = gis.properties["id"]
    if gis.properties["isPortal"]:
        return f"{gis.url}/{org_id}".lower()
    return org_id


def get_license_snapshot(gis, previous=None):
    taken_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    org_id = get_org_id(gis)
    problems = []
    if previous is not None and previous["org_id"] != org_id:
        raise ValueError("The previous snapshot is from another organization.")

    try:
        user_types = get_user_types(gis)
    except Exception as error:
        problems.append(format_error("User types", error))
        user_types = {type_id: dict(old) for type_id, old in previous["user_types"].items()} if previous else {}

    try:
        for type_id, total in get_user_type_totals(gis).items():
            if type_id not in user_types:
                user_types[type_id] = {"name": type_id, "total": None, "included": None}
            user_types[type_id]["total"] = total
    except Exception as error:
        problems.append(format_error("User type totals", error))

    try:
        role_names = get_role_names(gis)
    except Exception as error:
        problems.append(format_error("Role names", error))
        role_names = {}

    users = get_users(gis, user_types, role_names, previous, taken_at)
    apps, apps_ok, app_problems = add_app_licenses(gis, users, previous, taken_at)
    bundles, bundles_ok, bundle_problems = add_bundles(gis, users, previous, taken_at)
    return {
        "taken_at": taken_at,
        "org_id": org_id,
        "user_types": user_types,
        "apps": {**apps, **bundles},
        "lists_ok": {"app": apps_ok, "bundle": bundles_ok},
        "users": users,
        "problems": problems + app_problems + bundle_problems,
    }


def get_license_kind(app, entitlement):
    if app["type"] == "bundle":
        return "bundle"
    if entitlement in PRO_LEVELS:
        return "Pro level"
    if app["name"].lower() == "arcgis pro" and entitlement:
        return "extension"
    return "app license"


def get_license_source(snapshot, user, entitlement):
    included = snapshot["user_types"].get(user["user_type_id"], {}).get("included")
    if included is None:
        return "unknown"
    return "included" if entitlement in included else "add-on"


def get_user_licenses(user, app_ids):
    licenses = set()
    for app_id, app in user["apps"].items():
        if app_id in app_ids:
            for entitlement in app["entitlements"] or [""]:
                licenses.add((app_id, entitlement))
    return licenses


def describe_user_type_change(old_snapshot, new_snapshot, old_user, new_user):
    old = old_snapshot["user_types"].get(old_user["user_type_id"], {}).get("included")
    new = new_snapshot["user_types"].get(new_user["user_type_id"], {}).get("included")
    if old is None or new is None:
        return "user type changed"
    gained = sorted({new[code] for code in new if code not in old})
    lost = sorted({old[code] for code in old if code not in new})
    details = "user type changed"
    if gained:
        details += ". Now included: " + ", ".join(gained)
    if lost:
        details += ". No longer included: " + ", ".join(lost)
    return details


def compare_license_snapshots(old, new):
    if old["org_id"] != new["org_id"]:
        raise ValueError("The two snapshots are from different organizations.")
    if datetime.fromisoformat(old["taken_at"]) > datetime.fromisoformat(new["taken_at"]):
        raise ValueError("The first snapshot must be the older one.")

    rows = []
    all_apps = {**old["apps"], **new["apps"]}
    app_ids = {
        app_id for app_id, app in all_apps.items()
        if was_read(old, app_id, app["type"]) and was_read(new, app_id, app["type"])
    }

    def add_row(username, kind, change, app="", item="", before=None, after=None, source="", reason=""):
        rows.append({
            "username": username, "kind": kind, "app": app, "item": item, "change": change,
            "old": before, "new": after, "source": source, "reason": reason, "found_at": new["taken_at"],
        })

    nobody = {"user_type_id": None, "apps": {}}
    for username in sorted(set(old["users"]) | set(new["users"])):
        old_user = old["users"].get(username, nobody)
        new_user = new["users"].get(username, nobody)
        type_changed = False
        if old_user is nobody:
            add_row(username, "user", "added", after=new_user["user_type"], reason="new user")
        elif new_user is nobody:
            add_row(username, "user", "removed", before=old_user["user_type"], reason="user deleted")
        else:
            if None not in (old_user["user_type_id"], new_user["user_type_id"]):
                type_changed = old_user["user_type_id"] != new_user["user_type_id"]
            if type_changed:
                add_row(
                    username, "user type", "changed",
                    before=old_user["user_type"], after=new_user["user_type"],
                    reason=describe_user_type_change(old, new, old_user, new_user),
                )
            if None not in (old_user["role_id"], new_user["role_id"]) and old_user["role_id"] != new_user["role_id"]:
                add_row(username, "role", "changed", before=old_user["role"], after=new_user["role"])
            if None not in (old_user["disabled"], new_user["disabled"]) and old_user["disabled"] != new_user["disabled"]:
                add_row(
                    username, "status", "changed",
                    before="disabled" if old_user["disabled"] else "enabled",
                    after="disabled" if new_user["disabled"] else "enabled",
                )

        old_licenses = get_user_licenses(old_user, app_ids)
        new_licenses = get_user_licenses(new_user, app_ids)
        added = new_licenses - old_licenses
        removed = old_licenses - new_licenses
        old_levels = [pair for pair in removed if pair[1] in PRO_LEVELS]
        new_levels = [pair for pair in added if pair[1] in PRO_LEVELS]
        if len(old_levels) == 1 and len(new_levels) == 1 and old_levels[0][0] == new_levels[0][0]:
            app_id, level = new_levels[0]
            source = get_license_source(new, new_user, level)
            add_row(
                username, "Pro level", "changed", app=all_apps[app_id]["name"], item=level,
                before=PRO_LEVELS[old_levels[0][1]], after=PRO_LEVELS[level], source=source,
                reason="user type changed" if type_changed and source != "add-on" else "changed for this user",
            )
            added.remove(new_levels[0])
            removed.remove(old_levels[0])

        for app_id, entitlement in sorted(added):
            source = get_license_source(new, new_user, entitlement)
            if old_user is nobody:
                reason = "new user"
            elif app_id not in old["apps"]:
                reason = "new app in the organization"
            elif type_changed and source != "add-on":
                reason = "user type changed"
            else:
                reason = "given to this user"
            add_row(
                username, get_license_kind(all_apps[app_id], entitlement), "added",
                app=all_apps[app_id]["name"], item=entitlement, source=source, reason=reason,
            )
        for app_id, entitlement in sorted(removed):
            if new_user is nobody:
                reason = "user deleted"
            elif app_id not in new["apps"]:
                reason = "app is no longer active in the organization"
            elif type_changed:
                reason = "user type changed"
            else:
                reason = "taken from this user"
            add_row(
                username, get_license_kind(all_apps[app_id], entitlement), "removed",
                app=all_apps[app_id]["name"], item=entitlement,
                source=get_license_source(old, old_user, entitlement), reason=reason,
            )
    return rows


def get_license_usage(last_login, given, read_at, days):
    if not read_at:
        return "unknown"
    limit = (datetime.fromisoformat(read_at) - timedelta(days=days)).isoformat(timespec="seconds")
    if last_login is None:
        return "unknown"
    if last_login != "never" and last_login > limit:
        return "used"
    if given is not None and given > limit:
        return "new"
    return "never used" if last_login == "never" else "unused"


def find_unused_licenses(snapshot, days=UNUSED_AFTER_DAYS):
    if days <= 0:
        raise ValueError("days must be more than 0")
    rows = []

    def check(username, user, kind, app, item, last_login, given, read_at, first_seen, offline):
        usage = get_license_usage(last_login, given, read_at, days)
        if usage in ("unused", "never used"):
            rows.append({
                "username": username, "kind": kind, "app": app, "item": item, "usage": usage,
                "last_login": last_login, "first_seen": first_seen, "offline": offline,
                "disabled": user["disabled"],
            })

    for username, user in snapshot["users"].items():
        since = user["user_type_since"]
        check(
            username, user, "user type", "", user["user_type"], user["last_login"],
            given=since, read_at=snapshot["taken_at"], first_seen=since, offline=False,
        )
        for app_id, app in user["apps"].items():
            name = snapshot["apps"][app_id]["name"]
            for entitlement in app["entitlements"] or [""]:
                first_seen = app["entitlements"].get(entitlement)
                check(
                    username, user, get_license_kind(snapshot["apps"][app_id], entitlement),
                    name, entitlement, app["last_login"],
                    given=first_seen or user["created"], read_at=snapshot["apps"][app_id]["read_at"],
                    first_seen=first_seen, offline=app["offline"],
                )
    return rows


def find_disabled_users_with_licenses(snapshot):
    rows = []
    for username, user in snapshot["users"].items():
        if user["disabled"]:
            licenses = [
                snapshot["apps"][app_id]["name"] if snapshot["apps"][app_id]["type"] == "bundle"
                else f"{snapshot['apps'][app_id]['name']}: {', '.join(app['entitlements']) or 'app'}"
                for app_id, app in user["apps"].items()
            ]
            rows.append({"username": username, "user_type": user["user_type"], "licenses": licenses})
    return rows


def get_license_totals(snapshot):
    assigned = {}
    for user in snapshot["users"].values():
        key = ("user type", "", user["user_type_id"])
        assigned[key] = assigned.get(key, 0) + 1
        for app_id, app in user["apps"].items():
            for entitlement in app["entitlements"] or [""]:
                key = ("app", app_id, entitlement)
                assigned[key] = assigned.get(key, 0) + 1

    totals = {}
    for type_id, user_type in snapshot["user_types"].items():
        totals[("user type", "", type_id)] = user_type["total"]
    for app_id, app in snapshot["apps"].items():
        if app["ok"]:
            for entitlement, total in app["totals"].items():
                totals[("app", app_id, entitlement)] = total

    rows = []
    for key in list(totals) + [key for key in assigned if key not in totals]:
        group, app_id, item = key
        total = totals.get(key)
        if total is not None and total < 0:
            total = None
        used = assigned.get(key, 0)
        if group == "user type":
            kind, app_name = "user type", ""
            item = snapshot["user_types"].get(item, {}).get("name", item)
        else:
            app_name = snapshot["apps"][app_id]["name"]
            kind = get_license_kind(snapshot["apps"][app_id], item)
        rows.append({
            "kind": kind, "app": app_name, "item": item, "total": total, "assigned": used,
            "available": None if total is None else total - used,
        })
    return rows


def check_license_totals(gis, snapshot):
    ours = {}
    for user in snapshot["users"].values():
        key = ("", user["user_type_id"])
        ours[key] = ours.get(key, 0) + 1
        for app_id, app in user["apps"].items():
            if snapshot["apps"][app_id]["type"] == "bundle":
                continue
            for entitlement in app["entitlements"]:
                key = (app_id, entitlement)
                ours[key] = ours.get(key, 0) + 1

    arcgis_counts = {}
    for row in gis.users.counts("user_type", as_df=False):
        arcgis_counts[("", row["key"])] = row["count"]
    for row in gis.users.counts("app", as_df=False):
        arcgis_counts[(row["key"], row.get("secondaryKey"))] = row["count"]

    rows = []
    for key in list(arcgis_counts) + [key for key in ours if key not in arcgis_counts]:
        app_id, item = key
        rows.append({
            "app": snapshot["apps"].get(app_id, {}).get("name", app_id),
            "item": item,
            "ours": ours.get(key, 0),
            "arcgis": arcgis_counts.get(key, 0),
            "match": ours.get(key, 0) == arcgis_counts.get(key, 0),
        })
    return rows


def collect(gis, previous):
    """Take a snapshot and the four result lists. A different organization starts over."""
    if previous is not None and previous.get("org_id") != get_org_id(gis):
        previous = None
    snapshot = get_license_snapshot(gis, previous)
    changes = compare_license_snapshots(previous, snapshot) if previous else []
    try:
        for row in check_license_totals(gis, snapshot):
            if not row["match"]:
                label = row["app"] or "user type"
                snapshot["problems"].append(
                    f"Count mismatch for {label} {row['item']}: counted {row['ours']}, ArcGIS counted {row['arcgis']}"
                )
    except Exception as error:
        snapshot["problems"].append(format_error("License count check", error))
    return {
        "snapshot": snapshot,
        "changes": changes,
        "unused": find_unused_licenses(snapshot),
        "disabled": find_disabled_users_with_licenses(snapshot),
        "totals": get_license_totals(snapshot),
    }
