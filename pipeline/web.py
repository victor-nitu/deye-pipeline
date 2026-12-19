"""Single-process service for collection, backup jobs and private reads."""
import atexit
import json
import logging
import os
import secrets
import tempfile
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path
from uuid import uuid4
from zoneinfo import ZoneInfo

import duckdb
from astral import Observer
from astral.sun import sunrise, sunset
from flask import Flask, abort, g, jsonify, request, send_from_directory, session
from werkzeug.security import check_password_hash

from . import store
from .collector import Collector, POWER, stamp
from .config import automation_token
from .current import CurrentSourceError, CurrentSources
from .energy import flow_energy
from .weather import forecast
from .source import Source

LOG = logging.getLogger(__name__)


def flow_snapshot(db, station, zone):
    serials = {row[0] for row in db.execute(
        "SELECT serial FROM devices WHERE station=? AND kind='INVERTER'", [station]
    ).fetchall()}
    if not serials:
        return None
    rows = db.execute("""
        SELECT a.payload, a.fetched_at FROM archive a
        WHERE a.endpoint='device/latest' AND EXISTS (
            SELECT 1 FROM devices d WHERE d.station=? AND d.kind='INVERTER'
            AND list_contains(string_split(a.scope, ','), d.serial)
        )
        QUALIFY row_number() OVER (PARTITION BY a.scope ORDER BY a.fetched_at DESC)=1
    """, [station]).fetchall()
    devices = {}
    for payload, fetched_at in rows:
        for item in json.loads(payload).get("deviceDataList", []):
            serial = item.get("deviceSn")
            if serial in serials and (serial not in devices or fetched_at > devices[serial][1]):
                devices[serial] = (item, fetched_at)
    if not devices:
        return None

    fields = ("TotalSolarPower", "TotalGridPower", "BatteryPower", "UPSLoadPower",
              "TotalConsumptionPower")
    totals = dict.fromkeys(fields, None)
    charge = []
    measured = []
    for item, _ in devices.values():
        points = {point.get("key"): point.get("value") for point in item.get("dataList", [])}
        for field in fields:
            try:
                value = float(points[field])
            except (KeyError, TypeError, ValueError):
                continue
            totals[field] = (totals[field] or 0) + value
        try:
            charge.append(float(points["SOC"]))
        except (KeyError, TypeError, ValueError):
            pass
        if item.get("collectionTime") is not None:
            measured.append(stamp(item["collectionTime"], zone))
    consumption = totals["TotalConsumptionPower"]
    ups = totals["UPSLoadPower"]
    return {
        "solar": totals["TotalSolarPower"], "grid": totals["TotalGridPower"],
        "battery": totals["BatteryPower"], "battery_soc": sum(charge) / len(charge) if charge else None,
        "ups": ups, "home": max(0, consumption - ups) if consumption is not None and ups is not None else None,
        "stamp": max(measured) if measured else None,
        "fetched_at": max(fetched_at for _, fetched_at in devices.values()),
    }


def energy_totals(db, station, start, end):
    # Interpolate each pair only over its overlap with the requested interval.
    # Longer gaps are unknown, so they contribute no estimated energy.
    integrated = db.execute("""
        WITH samples AS (
            SELECT stamp, production, consumption,
                   lag(stamp) OVER readings AS previous_stamp,
                   lag(production) OVER readings AS previous_production,
                   lag(consumption) OVER readings AS previous_consumption
            FROM power
            WHERE station=? AND stamp BETWEEN ? - 900 AND ? + 900
            WINDOW readings AS (ORDER BY stamp)
        ), segments AS (
            SELECT *, greatest(previous_stamp, ?) AS first, least(stamp, ?) AS last
            FROM samples WHERE stamp - previous_stamp BETWEEN 1 AND 900
        ), clipped_segments AS (
            SELECT *, (last - first) / 3600.0 AS hours,
                   (first + last - 2 * previous_stamp) / (2.0 * (stamp - previous_stamp))
                       AS midpoint,
                   (first - previous_stamp) / (stamp - previous_stamp) AS first_fraction,
                   (last - previous_stamp) / (stamp - previous_stamp) AS last_fraction
            FROM segments WHERE last > first
        ), power_segments AS (
            SELECT hours,
                   previous_production + (production - previous_production) * midpoint
                       AS mean_production,
                   previous_consumption + (consumption - previous_consumption) * midpoint
                       AS mean_consumption,
                   previous_production - previous_consumption
                       + (production - previous_production - consumption + previous_consumption)
                           * first_fraction AS first_delta,
                   previous_production - previous_consumption
                       + (production - previous_production - consumption + previous_consumption)
                           * last_fraction AS last_delta
            FROM clipped_segments
        ), solar_surplus AS (
            SELECT *, CASE
                WHEN first_delta <= 0 AND last_delta <= 0 THEN 0
                WHEN first_delta >= 0 AND last_delta >= 0 THEN (first_delta + last_delta) / 2
                WHEN first_delta IS NOT NULL AND last_delta IS NOT NULL THEN
                    pow(greatest(first_delta, last_delta), 2) / (2 * abs(first_delta - last_delta))
            END AS mean_surplus
            FROM power_segments
        )
        SELECT sum(mean_production * hours), sum(mean_consumption * hours),
               sum(CASE WHEN mean_surplus IS NOT NULL
                   THEN greatest(0, mean_production - mean_surplus) * hours END),
               sum(mean_surplus * hours),
               sum(mean_production * hours) / nullif(sum(hours) FILTER (WHERE mean_production IS NOT NULL), 0),
               sum(mean_consumption * hours) / nullif(sum(hours) FILTER (WHERE mean_consumption IS NOT NULL), 0),
               sum((mean_production - mean_consumption) * hours) /
                   nullif(sum(hours) FILTER (WHERE mean_production - mean_consumption IS NOT NULL), 0),
               sum(hours * 3600) FILTER (WHERE mean_production - mean_consumption IS NOT NULL)
        FROM solar_surplus
    """, [station, start, end, start, end]).fetchone()
    flows = flow_energy(db, station, start, end)
    production, consumption, direct, surplus, avg_p, avg_c, avg_delta, seconds = integrated
    elapsed = max(0, min(end, int(time.time())) - start)
    # Only use a single set of measurements for the diagram and its breakdown.
    if flows["battery_solar_use"] is not None:
        direct = flows["flow_direct"]
        surplus = flows["flow_production"] - direct
    return {"production": production, "consumption": consumption,
            "average_production": avg_p, "average_consumption": avg_c, "average_delta": avg_delta,
            "station_seconds": seconds or 0, "elapsed_seconds": elapsed,
            "direct_solar_use": direct, "surplus": surplus,
            "savings": direct + flows["battery_solar_use"] if flows["battery_solar_use"] is not None else None,
            "delta": production - consumption if production is not None and consumption is not None
            else None, **flows}


def daily_readings(db, station, start, end, zone):
    local = datetime.fromtimestamp(start, ZoneInfo(zone))
    if local != local.replace(hour=0, minute=0, second=0, microsecond=0):
        return None
    if end != int((local + timedelta(days=1)).timestamp()):
        return None
    fields = ("production", "consumption", "grid_import", "total_export", "charge", "discharge")
    rows = db.execute("""
        SELECT stamp, production, consumption, grid_import, total_export, charge, discharge
        FROM daily_counters WHERE station=? AND day=?
    """, [station, local.date()]).fetchall()
    if not rows:
        return None
    return {"stamp": min(row[0] for row in rows),
            **{name: sum(values) if None not in values else None
               for name, values in zip(fields, list(zip(*rows))[1:])}}


def available_periods(db, station, start, zone):
    day = datetime.fromtimestamp(start, ZoneInfo(zone)).date()
    month = day.replace(day=1)
    previous_month = (month - timedelta(days=1)).replace(day=1)
    next_month = (month + timedelta(days=32)).replace(day=1)
    following_month = (next_month + timedelta(days=32)).replace(day=1)
    periods = (
        ("previous_day", day - timedelta(days=1), day),
        ("next_day", day + timedelta(days=1), day + timedelta(days=2)),
        ("previous_month", previous_month, month),
        ("next_month", next_month, following_month),
    )
    arguments = [value for name, first, last in periods
                 for value in (name, stamp(first.isoformat(), zone), stamp(last.isoformat(), zone))]
    return dict(db.execute("""
        SELECT period.name, EXISTS (
            SELECT 1 FROM power
            WHERE station=? AND stamp>=period.first_stamp AND stamp<period.last_stamp
            AND (production IS NOT NULL OR consumption IS NOT NULL)
        )
        FROM (VALUES (?, ?, ?), (?, ?, ?), (?, ?, ?), (?, ?, ?))
            AS period(name, first_stamp, last_stamp)
    """, [station, *arguments]).fetchall())


def solar_activity(db, station, zone, now):
    result = {"sunrise": None, "sunset": None,
              "production_started": None, "production_ceased": None}
    detail = db.execute("""
        SELECT payload FROM archive WHERE endpoint='station/detail' AND scope=?
        ORDER BY fetched_at DESC LIMIT 1
    """, [str(station)]).fetchone()
    if detail:
        payload = json.loads(detail[0])
        candidates = [payload]
        candidates.extend(payload.get(key) for key in ("station", "data")
                          if isinstance(payload.get(key), dict))
        location = next((candidate for candidate in candidates
                         if candidate.get("locationLat") is not None
                         and candidate.get("locationLng") is not None), None)
        if location:
            try:
                observer = Observer(float(location["locationLat"]),
                                    float(location["locationLng"]))
                timezone = ZoneInfo(zone)
                day = datetime.fromtimestamp(now, timezone).date()
                result["sunrise"] = int(sunrise(observer, day, timezone).timestamp())
                result["sunset"] = int(sunset(observer, day, timezone).timestamp())
            except (TypeError, ValueError, OverflowError):
                pass

    start = now - 86400
    samples = db.execute("""
        SELECT stamp, production FROM power
        WHERE station=? AND stamp>=? AND stamp<=? AND production IS NOT NULL
        ORDER BY stamp
    """, [station, start - 1800, now]).fetchall()
    previous = None
    for stamp_value, production in samples:
        active = production > 0.05
        if previous:
            previous_stamp, previous_active = previous
            if (stamp_value - previous_stamp <= 1800 and active != previous_active
                    and stamp_value >= start):
                result["production_started" if active else "production_ceased"] = stamp_value
        previous = (stamp_value, active)
    return result


class Service:
    def __init__(self):
        owner = store.exclusive_owner()
        owner.__enter__()
        atexit.register(owner.__exit__, None, None, None)
        self.db = duckdb.connect(str(store.DB))
        self.db.execute(store.SCHEMA)
        self.db.execute("UPDATE jobs SET state='queued' WHERE state='running' "
                        "AND kind IN ('telemetry', 'inventory')")
        self.db.execute("UPDATE jobs SET state='failed', detail='Service restarted' WHERE state='running'")
        self.jobs_lock = threading.Lock()
        self.wake = threading.Event()
        self.collector = Collector(Source())
        self.collector.backfill_flow_power(self.db)
        if self.collector.window <= 0:
            raise ValueError("History window must be positive")

    def start(self):
        for target in (self.collect_loop, self.backup_loop, self.weather_loop):
            threading.Thread(target=target, daemon=True).start()

    def queue(self, db, kind, owner, target):
        now = int(time.time())
        encoded = json.dumps(target, sort_keys=True)
        with self.jobs_lock:
            existing = db.execute("""
                SELECT id FROM jobs WHERE kind=? AND target::VARCHAR=?
                AND state IN ('queued', 'running')
            """, [kind, encoded]).fetchone()
            if kind == "refetch":
                accepted = db.execute("""
                    SELECT count(*) FROM refetch_requests WHERE owner=? AND created>?
                """, [owner, now - 60]).fetchone()[0]
                if accepted >= 2:
                    abort(429, "Two refetches per user per rolling minute")
                db.execute("INSERT INTO refetch_requests VALUES (?, ?)", [owner, now])
                db.execute("DELETE FROM refetch_requests WHERE created<=?", [now - 60])
            if existing:
                return existing[0]
            if kind == "live":
                station_cached = db.execute("""
                    SELECT 1 FROM archive WHERE endpoint='station/latest' AND scope=?
                    AND fetched_at>? LIMIT 1
                """, [str(target["station"]), now - 5]).fetchone()
                inverter_count = db.execute("""
                    SELECT count(*) FROM devices WHERE station=? AND kind='INVERTER'
                """, [target["station"]]).fetchone()[0]
                fresh_inverters = db.execute("""
                    SELECT count(DISTINCT d.serial) FROM devices d JOIN archive a
                    ON a.endpoint='device/latest'
                    AND list_contains(string_split(a.scope, ','), d.serial)
                    WHERE d.station=? AND d.kind='INVERTER' AND a.fetched_at>?
                """, [target["station"], now - 5]).fetchone()[0]
                if station_cached and fresh_inverters == inverter_count:
                    return None
                recent = db.execute("""
                    SELECT id FROM jobs WHERE kind='live' AND target::VARCHAR=? AND created>?
                    ORDER BY created DESC LIMIT 1
                """, [encoded, now - 5]).fetchone()
                if recent:
                    return recent[0]
                db.execute("DELETE FROM jobs WHERE kind='live' AND created<? "
                           "AND state IN ('completed', 'failed')", [now - 3600])
            if kind in ("telemetry", "inventory"):
                db.execute("DELETE FROM jobs WHERE kind=? AND created<? "
                           "AND state IN ('completed', 'failed')", [kind, now - 7 * 86400])
            job_id = uuid4().hex
            db.execute("INSERT INTO jobs VALUES (?, ?, ?, ?, ?, 'queued', NULL)",
                       [job_id, kind, owner, encoded, now])
        self.wake.set()
        return job_id

    def take(self, db, kind):
        with self.jobs_lock:
            job = db.execute("""
                SELECT id, target FROM jobs WHERE kind=? AND state='queued'
                ORDER BY created, id LIMIT 1
            """, [kind]).fetchone()
            if job:
                db.execute("UPDATE jobs SET state='running' WHERE id=?", [job[0]])
        return job

    @staticmethod
    def finish(db, job, state, detail=None):
        db.execute("UPDATE jobs SET state=?, detail=? WHERE id=?", [state, detail, job])

    def weather_loop(self):
        # Keep collecting even when nobody has the dashboard open.
        with self.db.cursor() as db:
            while True:
                for station, zone in db.execute("SELECT id, zone FROM stations").fetchall():
                    try:
                        forecast(db, station, zone)
                    except Exception:
                        LOG.warning("Forecast unavailable for station %s", station)
                time.sleep(1800)

    def backup_loop(self):
        with self.db.cursor() as db:
            while True:
                job = self.take(db, "backup")
                if not job:
                    time.sleep(1)
                    continue
                try:
                    self.finish(db, job[0], "completed", store.backup(db))
                except Exception:
                    LOG.exception("Backup failed")
                    self.finish(db, job[0], "failed", "See service logs")

    def collect_loop(self):
        active = {}
        with self.db.cursor() as db:
            while True:
                live = self.take(db, "live")
                if live:
                    try:
                        self.collector.live_power(db, json.loads(live[1])["station"])
                        self.finish(db, live[0], "completed")
                    except Exception:
                        LOG.exception("Live power refresh failed")
                        self.finish(db, live[0], "failed", "Live refresh failed. Showing saved readings.")
                if "inventory" not in active:
                    job = self.take(db, "inventory")
                    if job:
                        try:
                            self.collector.inventory(db)
                            active["inventory"] = (job[0], self.collector.sync(db, reports=True))
                        except Exception:
                            LOG.exception("Inventory sync failed")
                            self.finish(db, job[0], "failed", "See service logs")
                for kind in ("telemetry", "inventory", "refetch"):
                    if kind not in active and kind != "inventory":
                        job = self.take(db, kind)
                        if job:
                            target = json.loads(job[1])
                            interval = target.get("bounds")
                            steps = self.collector.sync(db, target.get("station"), interval,
                                                        latest=kind == "refetch" and interval is None)
                            active[kind] = (job[0], steps)
                    if kind in active:
                        job_id, steps = active[kind]
                        try:
                            next(steps)
                        except StopIteration:
                            self.finish(db, job_id, "completed")
                            del active[kind]
                        except Exception:
                            LOG.exception("%s job failed", kind)
                            self.finish(db, job_id, "failed", "See service logs")
                            del active[kind]
                        break
                else:
                    self.wake.wait(1)
                    self.wake.clear()


def session_secret():
    configured = os.getenv("SESSION_SECRET")
    if configured:
        return configured
    path = store.DB.with_suffix(".session-key")
    try:
        return path.read_text().strip()
    except FileNotFoundError:
        pass
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as temporary:
        candidate = Path(temporary.name)
        try:
            temporary.write(secrets.token_hex(32) + "\n")
            temporary.flush()
            try:
                os.link(candidate, path)
            except FileExistsError:
                pass
        finally:
            candidate.unlink()
    return path.read_text().strip()


def create_app(service=None, start=True):
    service = service or Service()
    current_sources = CurrentSources(flow_snapshot)
    frontend = Path(__file__).resolve().parents[1] / "frontend" / "dist"
    app = Flask(__name__, static_folder=frontend / "assets", static_url_path="/assets")
    app.secret_key = session_secret()
    app.config.update(SESSION_COOKIE_SAMESITE="Strict",
                      SESSION_COOKIE_SECURE=os.getenv("SECURE_COOKIES") == "1")

    def database():
        if "db" not in g:
            g.db = service.db.cursor()
        return g.db

    @app.teardown_appcontext
    def close(_error):
        if "db" in g:
            g.db.close()

    def access(flag=None):
        if session.get("guest"):
            if flag == 1:
                abort(403)
            return True, False
        user = database().execute("SELECT can_read, can_refetch FROM users WHERE name=?",
                                  [session.get("user")]).fetchone()
        if user is None:
            abort(401)
        if flag is not None and not user[flag]:
            abort(403)
        return user

    def automation_access():
        expected = automation_token()
        if not expected or not secrets.compare_digest(
            request.headers.get("Authorization", "").encode(), f"Bearer {expected}".encode()
        ):
            abort(401)

    @app.get("/")
    @app.get("/flow")
    @app.get("/history")
    @app.get("/weather")
    def index():
        return send_from_directory(frontend, "index.html")

    @app.post("/api/login")
    def login():
        body = request.get_json()
        if not isinstance(body, dict) or not all(isinstance(body.get(key), str)
                                                 for key in ("user", "password")):
            abort(400)
        user = database().execute("SELECT password FROM users WHERE name=?",
                                  [body["user"]]).fetchone()
        if not user or not check_password_hash(user[0], body["password"]):
            abort(401)
        session.clear()
        session["user"] = body["user"]
        return {"ok": True}

    @app.post("/api/guest")
    def guest():
        session.clear()
        session["guest"] = True
        return {"ok": True}

    @app.post("/api/logout")
    def logout():
        request.get_json()
        session.clear()
        return {"ok": True}

    @app.get("/api/stations")
    def stations():
        flags = access()
        is_guest = bool(session.get("guest"))
        rows = database().execute("""
            WITH details AS (
                SELECT scope, arg_max(payload, fetched_at) AS data FROM archive
                WHERE endpoint='station/detail' GROUP BY scope
            )
            SELECT id, name, zone, try_cast(coalesce(
                json_extract_string(data, '$.station.installedCapacity'),
                json_extract_string(data, '$.installedCapacity'),
                json_extract_string(data, '$.data.installedCapacity')) AS DOUBLE)
            FROM stations LEFT JOIN details ON scope=cast(id AS VARCHAR) ORDER BY name
        """).fetchall()
        station_ids = [row[0] for row in rows]
        return {"can_read": flags[0], "can_refetch": flags[1],
                "can_live": bool(flags[0]) and not is_guest,
                "guest": is_guest,
                "dongle_stations": current_sources.config.available(station_ids) if flags[0] else [],
                "stations": [{"id": item[0], "name": item[1], "zone": item[2], "capacity_kw": item[3]} for item in rows]
                if any(flags) else []}

    def station_zone(station):
        row = database().execute("SELECT zone FROM stations WHERE id=?", [station]).fetchone()
        if row is None:
            abort(404)
        return row[0]

    @app.get("/api/stations/<int:station>/weather")
    def weather(station):
        access(0)
        zone = station_zone(station)
        try:
            return forecast(database(), station, zone)
        except (OSError, ValueError, KeyError, TypeError):
            abort(503, "Solar forecast unavailable.")

    @app.get("/api/stations/<int:station>/current")
    def current(station):
        access(0)
        zone = station_zone(station)
        try:
            return current_sources.read(request.args.get("source", "cloud"),
                                        database(), station, zone)
        except ValueError as error:
            abort(400, str(error))
        except CurrentSourceError as error:
            abort(503, str(error))

    def bounds(start, end, zone):
        try:
            first, last = stamp(start, zone), stamp(end, zone)
            if first >= last:
                raise ValueError
            return [first, last]
        except (ValueError, TypeError, OverflowError):
            abort(400, "Provide a start and end with end later than start")

    @app.get("/api/stations/<int:station>/power")
    def power(station):
        access(0)
        zone = station_zone(station)
        today = datetime.now(ZoneInfo(zone)).date()
        start, end = bounds(request.args.get("start", today.isoformat()),
                            request.args.get("end", (today + timedelta(days=1)).isoformat()), zone)
        width = max(1, (end - start + 1499) // 1500)
        db = database()
        with store.transaction(db):
            rows = db.execute("""
            SELECT min(stamp), avg(production), avg(consumption) FROM power
            WHERE station=? AND stamp>=? AND stamp<? GROUP BY (stamp-?) // ? ORDER BY 1
            """, [station, start, end, start, width]).fetchall()
            raw_rows = db.execute("""
                WITH inverter_buckets AS (
                    SELECT serial, (stamp-?) // ? AS bucket, min(stamp) AS first_stamp,
                           avg(battery) AS battery, avg(home) AS home,
                           avg(grid) AS grid, avg(solar) AS solar, avg(ups) AS ups
                    FROM flow_power WHERE station=? AND stamp>=? AND stamp<?
                    GROUP BY serial, bucket
                )
                SELECT min(first_stamp), sum(battery)/1000, sum(home)/1000,
                       sum(grid)/1000, sum(solar)/1000, sum(ups)/1000
                FROM inverter_buckets GROUP BY bucket ORDER BY bucket
            """, [start, width, station, start, end]).fetchall()
            stats = db.execute("""
                SELECT max(production), max(consumption), count(production - consumption)
                FROM power WHERE station=? AND stamp>=? AND stamp<?
            """, [station, start, end]).fetchone()
            latest = db.execute("""
                SELECT stamp, production, consumption, production - consumption
                FROM power WHERE station=? AND stamp>=? AND stamp<? AND stamp<=?
                AND (production IS NOT NULL OR consumption IS NOT NULL)
                ORDER BY stamp DESC LIMIT 1
            """, [station, start, end, int(time.time())]).fetchone()
            pagination = available_periods(db, station, start, zone)
            totals = energy_totals(db, station, start, end)
            totals["counters"] = daily_readings(db, station, start, end, zone)
            averages = {key: totals.pop(key) for key in ("average_production", "average_consumption", "average_delta")}
        checkpoint = database().execute("SELECT fetched_at, through FROM coverage WHERE endpoint=? AND scope=?",
                                        [POWER, str(station)]).fetchone()
        latest_fetch = db.execute("""
            SELECT max(fetched_at) FROM archive WHERE endpoint='station/latest' AND scope=?
        """, [str(station)]).fetchone()[0]
        return {"zone": zone, "start": start, "end": end, "bucket_seconds": width,
                "points": rows, "raw_points": raw_rows, "stats": {
                    **averages, "peak_production": stats[0], "peak_consumption": stats[1],
                    "paired_readings": stats[2],
                }, "totals": totals, "fetched_at": checkpoint[0] if checkpoint else None,
                "latest_fetched_at": latest_fetch, "pagination": pagination,
                "latest": dict(zip(("stamp", "production", "consumption", "delta"), latest))
                if latest else None, "flow": flow_snapshot(db, station, zone),
                "solar_activity": solar_activity(db, station, zone, int(time.time())),
                "covered_through": checkpoint[1] if checkpoint else None}

    @app.get("/api/archive")
    def raw_archive():
        access(0)
        args = request.args
        rows = database().execute("""
            SELECT digest, endpoint, scope, request, payload, fetched_at FROM archive
            WHERE (? IS NULL OR endpoint=?) AND (? IS NULL OR scope=?) AND digest>?
            ORDER BY digest LIMIT 100
        """, [args.get("endpoint"), args.get("endpoint"), args.get("scope"),
              args.get("scope"), args.get("after", "")]).fetchall()
        return jsonify([dict(digest=row[0], endpoint=row[1], scope=row[2],
                             request=json.loads(row[3]), payload=json.loads(row[4]),
                             fetched_at=row[5]) for row in rows])

    @app.post("/api/stations/<int:station>/refetch")
    def refetch(station):
        access(1)
        zone = station_zone(station)
        body = request.get_json()
        if not isinstance(body, dict):
            abort(400)
        interval = bounds(body.get("start"), body.get("end"), zone) if body else None
        job_id = service.queue(database(), "refetch", session["user"],
                               {"station": station, "bounds": interval})
        return {"id": job_id}, 202

    @app.post("/api/stations/<int:station>/live")
    def live_power(station):
        access(0)
        station_zone(station)
        if request.get_json() != {}:
            abort(400)
        return {"id": service.queue(database(), "live", session.get("user", "guest"),
                                    {"station": station})}, 202

    @app.get("/api/jobs/<job_id>")
    def job(job_id):
        row = database().execute("SELECT kind, state, detail FROM jobs WHERE id=?", [job_id]).fetchone()
        if row is None:
            abort(404)
        if row[0] in ("backup", "telemetry", "inventory"):
            automation_access()
        elif row[0] == "live":
            access(0)
        else:
            access(1)
        return {"state": row[1], "detail": row[2]}

    @app.post("/internal/sync/<kind>")
    def queue_sync(kind):
        automation_access()
        if kind not in ("telemetry", "inventory"):
            abort(404)
        return {"id": service.queue(database(), kind, "scheduler", {})}, 202

    @app.post("/internal/backup")
    def queue_backup():
        automation_access()
        return {"id": service.queue(database(), "backup", "cron", {})}, 202

    @app.errorhandler(400)
    @app.errorhandler(401)
    @app.errorhandler(403)
    @app.errorhandler(404)
    @app.errorhandler(429)
    @app.errorhandler(503)
    def http_error(error):
        return {"error": error.description}, error.code

    if start:
        service.start()
    return app
