"""DuckDB schema and consistent online backups."""
import hashlib
import fcntl
import json
import os
import shutil
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

import duckdb


DB = Path(os.getenv("DATABASE_PATH", "/data/deye.duckdb"))
BACKUPS = Path(os.getenv("BACKUP_PATH", "/backups"))
SCHEMA = """
CREATE TABLE IF NOT EXISTS archive (
    digest VARCHAR PRIMARY KEY, endpoint VARCHAR, scope VARCHAR,
    request JSON, payload JSON, fetched_at BIGINT
);
CREATE TABLE IF NOT EXISTS coverage (
    endpoint VARCHAR, scope VARCHAR, through BIGINT, fetched_at BIGINT,
    PRIMARY KEY (endpoint, scope)
);
CREATE TABLE IF NOT EXISTS stations (id BIGINT PRIMARY KEY, name VARCHAR, zone VARCHAR, first_stamp BIGINT);
CREATE TABLE IF NOT EXISTS devices (serial VARCHAR, kind VARCHAR, station BIGINT,
    points JSON, PRIMARY KEY (serial, kind));
CREATE TABLE IF NOT EXISTS power (station BIGINT, stamp BIGINT, production DOUBLE,
    consumption DOUBLE, PRIMARY KEY (station, stamp));
CREATE TABLE IF NOT EXISTS flow_power (
    station BIGINT, serial VARCHAR, stamp BIGINT, battery DOUBLE, home DOUBLE,
    grid DOUBLE, solar DOUBLE, ups DOUBLE, PRIMARY KEY (station, serial, stamp)
);
CREATE TABLE IF NOT EXISTS solar_forecasts (
    station BIGINT, issued BIGINT, issue_day DATE, target_day DATE, forecast JSON,
    PRIMARY KEY (station, issued, target_day)
);
CREATE TABLE IF NOT EXISTS daily_counters (
    station BIGINT, serial VARCHAR, day DATE, stamp BIGINT,
    production DOUBLE, consumption DOUBLE, grid_import DOUBLE, total_export DOUBLE,
    charge DOUBLE, discharge DOUBLE, PRIMARY KEY (station, serial, day)
);
CREATE TABLE IF NOT EXISTS users (name VARCHAR PRIMARY KEY, password VARCHAR,
    can_read BOOLEAN, can_refetch BOOLEAN);
CREATE TABLE IF NOT EXISTS jobs (id VARCHAR PRIMARY KEY, kind VARCHAR, owner VARCHAR,
    target JSON, created BIGINT, state VARCHAR, detail VARCHAR);
CREATE TABLE IF NOT EXISTS refetch_requests (owner VARCHAR, created BIGINT);
"""


@contextmanager
def exclusive_owner():
    DB.parent.mkdir(parents=True, exist_ok=True)
    with DB.with_suffix(".lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError("Stop the pipeline before running offline maintenance") from None
        yield


@contextmanager
def transaction(connection):
    connection.execute("BEGIN")
    try:
        yield
        connection.execute("COMMIT")
    except BaseException:
        connection.execute("ROLLBACK")
        raise


def archive(connection, endpoint, scope, request, payload, fetched):
    content = {key: value for key, value in payload.items() if key != "requestId"}
    digest = hashlib.sha256(json.dumps([endpoint, scope, request, content],
                                      sort_keys=True).encode()).hexdigest()
    connection.execute("""
        INSERT INTO archive VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (digest) DO UPDATE SET fetched_at = excluded.fetched_at
    """, [digest, endpoint, scope, json.dumps(request), json.dumps(payload), fetched])


def verify(path):
    with duckdb.connect(str(path), read_only=True) as db:
        return {table: db.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
                for table in ("archive", "coverage", "stations", "devices", "power", "users",
                              "jobs", "refetch_requests")}


def checksum(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def backup(cursor):
    BACKUPS.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=BACKUPS) as temporary:
        candidate = Path(temporary) / "snapshot.duckdb"
        cursor.execute("ATTACH ? AS snapshot", [str(candidate)])
        try:
            database = cursor.execute("SELECT current_database()").fetchone()[0].replace('"', '""')
            with transaction(cursor):
                cursor.execute(f'COPY FROM DATABASE "{database}" TO snapshot')
        finally:
            cursor.execute("DETACH snapshot")
        verify(candidate)
        destination = BACKUPS / f"deye-{time.time_ns()}.duckdb"
        manifest = candidate.with_suffix(".sha256")
        manifest.write_text(checksum(candidate) + "\n")
        os.replace(manifest, destination.with_suffix(".sha256"))
        os.replace(candidate, destination)
        return destination.name


def restore(source):
    source = Path(source)
    with tempfile.TemporaryDirectory(dir=DB.parent) as temporary:
        candidate = Path(temporary) / DB.name
        shutil.copyfile(source, candidate)
        if checksum(candidate) != source.with_suffix(".sha256").read_text().strip():
            raise ValueError("Backup checksum mismatch")
        verify(candidate)
        quarantine = DB.parent / f"quarantine-{time.time_ns()}"
        quarantine.mkdir()
        moved = []
        try:
            for path in (DB, DB.with_suffix(DB.suffix + ".wal")):
                if path.exists():
                    destination = quarantine / path.name
                    path.rename(destination)
                    moved.append((destination, path))
            os.replace(candidate, DB)
        except OSError:
            for destination, path in reversed(moved):
                destination.rename(path)
            raise
    return quarantine
