"""Offline user and recovery commands and online backup requests."""
import argparse
import getpass
import json
from urllib.request import Request, urlopen

import duckdb
from werkzeug.security import generate_password_hash

from . import store
from .config import automation_token


def main():
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="command", required=True)
    user = commands.add_parser("user")
    user.add_argument("name")
    user.add_argument("--read", action="store_true")
    user.add_argument("--refetch", action="store_true")
    user.add_argument("--create-only", action="store_true")
    restore = commands.add_parser("restore")
    restore.add_argument("backup")
    backup = commands.add_parser("backup")
    backup.add_argument("--url", default="http://127.0.0.1:8080")
    status = commands.add_parser("backup-status")
    status.add_argument("id")
    status.add_argument("--url", default="http://127.0.0.1:8080")
    args = parser.parse_args()
    if args.command == "user":
        store.DB.parent.mkdir(parents=True, exist_ok=True)
        with store.exclusive_owner(), duckdb.connect(str(store.DB)) as db:
            db.execute(store.SCHEMA)
            if args.create_only and db.execute(
                "SELECT 1 FROM users WHERE name=?", [args.name]
            ).fetchone():
                print("Account already exists")
                return
            password = getpass.getpass("Password: ")
            if len(password) < 12:
                parser.error("Use a password of at least 12 characters")
            if password != getpass.getpass("Confirm password: "):
                parser.error("Passwords differ")
            db.execute("INSERT OR REPLACE INTO users VALUES (?, ?, ?, ?)",
                       [args.name, generate_password_hash(password), args.read, args.refetch])
    elif args.command == "restore":
        with store.exclusive_owner():
            print(store.restore(args.backup))
    else:
        token = automation_token()
        if not token:
            parser.error("Configure BACKUP_TOKEN or mount the backup token file")
        route = "/internal/backup" if args.command == "backup" else f"/api/jobs/{args.id}"
        method = "POST" if args.command == "backup" else "GET"
        request = Request(args.url.rstrip("/") + route, method=method,
                          headers={"Authorization": f"Bearer {token}"})
        with urlopen(request, timeout=10) as response:
            print(json.dumps(json.load(response)))


if __name__ == "__main__":
    main()
