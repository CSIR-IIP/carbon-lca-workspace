#!/usr/bin/env python3
"""One-time migration of the supplied Carbon LCA SQLite data to Cloud Firestore.

Run locally. Never commit the Firebase service-account key or migration-user-map.json.
Firebase Authentication users must be created in the Firebase Console first, with
new passwords. The legacy scrypt hashes are intentionally NOT exported/imported.
"""
from __future__ import annotations

import argparse
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import firebase_admin
from firebase_admin import auth, credentials, firestore

COLLECTIONS = ("emissionFactors", "projects", "processes", "flows")


def parse_datetime(value: Any):
    if not value:
        return datetime.now(timezone.utc)
    if isinstance(value, datetime):
        return value
    text = str(value).replace("Z", "+00:00")
    try:
        result = datetime.fromisoformat(text)
    except ValueError:
        return datetime.now(timezone.utc)
    return result if result.tzinfo else result.replace(tzinfo=timezone.utc)


def chunks(rows, size=400):
    for start in range(0, len(rows), size):
        yield rows[start:start + size]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--sqlite", default="lca.db", help="Path to the existing SQLite database")
    parser.add_argument("--service-account", required=True, help="Path to a Firebase service-account JSON file")
    parser.add_argument("--user-map", default="migration-user-map.json", help="Username-to-email JSON mapping")
    parser.add_argument("--dry-run", action="store_true", help="Validate mappings and counts without writing")
    args = parser.parse_args()

    sqlite_path = Path(args.sqlite).resolve()
    key_path = Path(args.service_account).resolve()
    map_path = Path(args.user_map).resolve()
    if not sqlite_path.is_file():
        raise SystemExit(f"SQLite database not found: {sqlite_path}")
    if not key_path.is_file():
        raise SystemExit(f"Service-account file not found: {key_path}")
    if not map_path.is_file():
        raise SystemExit(f"User map not found: {map_path}")

    mapping = json.loads(map_path.read_text(encoding="utf-8"))
    if not isinstance(mapping, dict):
        raise SystemExit("User map must be a JSON object: {username: email}")

    conn = sqlite3.connect(str(sqlite_path))
    conn.row_factory = sqlite3.Row
    users = [dict(row) for row in conn.execute(
        "SELECT id, username, role FROM users ORDER BY id"
    ).fetchall()]
    missing = [u["username"] for u in users if not mapping.get(u["username"])]
    if missing:
        raise SystemExit("Missing email mappings for: " + ", ".join(missing))

    project_rows = [dict(row) for row in conn.execute(
        "SELECT id, name, description, created_at, owner_id FROM projects ORDER BY id"
    ).fetchall()]
    process_rows = [dict(row) for row in conn.execute(
        "SELECT id, project_id, name, order_index FROM processes ORDER BY project_id, order_index, id"
    ).fetchall()]
    flow_rows = [dict(row) for row in conn.execute(
        """SELECT id, process_id, direction, name, amount, unit, inventory_id,
                  source_flow_id, is_burdened, is_reference_product, is_auto_output,
                  include_in_mass_allocation
           FROM flows ORDER BY process_id, id"""
    ).fetchall()]
    factor_rows = [dict(row) for row in conn.execute(
        """SELECT id, name, unit, factor, factor_unit, category, source
           FROM emission_factors ORDER BY id"""
    ).fetchall()]

    firebase_admin.initialize_app(credentials.Certificate(str(key_path)))
    db = firestore.client()

    uid_by_username = {}
    for user in users:
        email = mapping[user["username"]].strip().lower()
        try:
            firebase_user = auth.get_user_by_email(email)
        except auth.UserNotFoundError:
            raise SystemExit(
                f"Firebase Auth user not found for {user['username']}. "
                f"Create {email} in Firebase Console first, then rerun."
            )
        uid_by_username[user["username"]] = firebase_user.uid

    username_by_id = {u["id"]: u["username"] for u in users}
    owner_by_project = {}
    for project in project_rows:
        username = username_by_id.get(project["owner_id"], "admin")
        if username not in uid_by_username:
            username = "admin"
        owner_by_project[project["id"]] = uid_by_username[username]

    project_by_process = {p["id"]: p["project_id"] for p in process_rows}
    output_owner_by_factor = {}
    for flow in flow_rows:
        if flow["direction"] == "output" and flow["inventory_id"] is not None:
            project_id = project_by_process.get(flow["process_id"])
            if project_id is not None:
                output_owner_by_factor.setdefault(
                    flow["inventory_id"], owner_by_project[project_id]
                )

    docs = []
    for user in users:
        email = mapping[user["username"]].strip().lower()
        uid = uid_by_username[user["username"]]
        docs.append(("users", uid, {
            "uid": uid, "email": email, "username": user["username"],
            "role": user["role"], "active": True,
            "legacyUserId": user["id"], "mustChangePassword": True,
        }))

    for factor in factor_rows:
        factor["ownerUid"] = (
            output_owner_by_factor.get(factor["id"])
            if factor.get("category") == "process output" else None
        )
        docs.append(("emissionFactors", str(factor["id"]), factor))

    for project in project_rows:
        owner_uid = owner_by_project[project["id"]]
        project["ownerUid"] = owner_uid
        project["created_at"] = parse_datetime(project.get("created_at"))
        docs.append(("projects", str(project["id"]), project))

    for process in process_rows:
        project_id = process["project_id"]
        process["projectId"] = project_id
        process["ownerUid"] = owner_by_project[project_id]
        del process["project_id"]
        docs.append(("processes", str(process["id"]), process))

    for flow in flow_rows:
        project_id = project_by_process[flow["process_id"]]
        flow["projectId"] = project_id
        flow["processId"] = flow["process_id"]
        flow["ownerUid"] = owner_by_project[project_id]
        flow["is_burdened"] = bool(flow["is_burdened"])
        flow["is_reference_product"] = bool(flow["is_reference_product"])
        flow["is_auto_output"] = bool(flow["is_auto_output"])
        flow["include_in_mass_allocation"] = bool(
            True if flow["include_in_mass_allocation"] is None
            else flow["include_in_mass_allocation"]
        )
        del flow["process_id"]
        docs.append(("flows", str(flow["id"]), flow))

    counters = {
        "emissionFactors": max([x["id"] for x in factor_rows] or [0]) + 1,
        "projects": max([x["id"] for x in project_rows] or [0]) + 1,
        "processes": max([x["id"] for x in process_rows] or [0]) + 1,
        "flows": max([x["id"] for x in flow_rows] or [0]) + 1,
    }

    print("Migration validation")
    print(f"  Users: {len(users)}")
    print(f"  Projects: {len(project_rows)}")
    print(f"  Processes: {len(process_rows)}")
    print(f"  Flows: {len(flow_rows)}")
    print(f"  Emission factors: {len(factor_rows)}")
    print(f"  Firestore documents to write: {len(docs) + len(counters)}")
    print("  Legacy password hashes: not migrated; Firebase passwords must be reset.")
    if args.dry_run:
        print("Dry run complete. No Firestore documents were written.")
        return

    for group in chunks(docs):
        batch = db.batch()
        for collection, doc_id, data in group:
            batch.set(db.collection(collection).document(doc_id), data)
        batch.commit()

    batch = db.batch()
    for collection, next_id in counters.items():
        batch.set(
            db.collection("counters").document(collection),
            {"nextId": next_id},
        )
    batch.commit()
    print("Firestore import complete. Verify the counts in Firebase Console before switching the live app.")


if __name__ == "__main__":
    main()
