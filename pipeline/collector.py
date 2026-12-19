"""Inventory discovery and checkpointed collection."""
import json
import logging
import os
import time
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .source import DeyeAPIError
from .store import archive, transaction

POWER = "station/history/power"
LOG = logging.getLogger(__name__)


def stamp(value, zone):
    if isinstance(value, (int, float)) or str(value).isdigit():
        number = int(value)
        return number // 1000 if number >= 100_000_000_000 else number
    parsed = datetime.fromisoformat(value)
    return int((parsed if parsed.tzinfo else parsed.replace(tzinfo=ZoneInfo(zone))).timestamp())


def local_date(value, zone):
    return datetime.fromtimestamp(value, ZoneInfo(zone)).date()


class Collector:
    def __init__(self, source):
        self.source = source
        self.overlap = int(os.getenv("SYNC_OVERLAP_SECONDS", "600"))
        self.window = int(os.getenv("HISTORY_WINDOW_SECONDS", "3600"))
        self.history_start = os.environ.get("HISTORY_START")
        self.default_zone = os.getenv("STATION_TIMEZONE", "Europe/Bucharest")
        self.watts_per_unit = float(os.getenv("DEYE_WATTS_PER_POWER_UNIT", "1"))

    def collect(self, db, endpoint, scope, request, field=None, paginated=False,
                through=None, zone=None):
        rows = []
        fetched = int(time.time())
        pages = []
        seen = set()
        page = 1
        size = 100
        while True:
            body = {**request, "page": page, "size": size} if paginated else request
            payload = self.source.fetch(endpoint, body)
            pages.append((body, payload))
            if field:
                batch = payload.get(field, [])
                if not isinstance(batch, list):
                    raise ValueError(f"{endpoint} returned an invalid {field}")
                rows.extend(batch)
            total = payload.get("total")
            if not paginated and field and total is not None and len(rows) < int(total):
                raise RuntimeError(f"{endpoint} truncated its response; reduce the history window")
            if not paginated or (total is not None and len(rows) >= int(total)):
                break
            if not batch:
                if total is not None and len(rows) < int(total):
                    raise RuntimeError(f"{endpoint} returned an incomplete page sequence")
                break
            if total is None and len(batch) < size:
                break
            fingerprint = json.dumps(batch, sort_keys=True)
            if fingerprint in seen:
                raise RuntimeError(f"{endpoint} repeated a page")
            seen.add(fingerprint)
            page += 1
        with transaction(db):
            for body, payload in pages:
                archive(db, endpoint, scope, body, payload, fetched)
            if endpoint == POWER:
                for row in rows:
                    timestamp = row.get("timeStamp")
                    if timestamp is None:
                        raise ValueError("Station power sample has no timestamp")
                    self.save_power(db, int(scope), stamp(timestamp, zone), row)
            elif endpoint == "station/latest":
                latest = pages[0][1]
                timestamp = latest.get("lastUpdateTime")
                if timestamp is not None and any(latest.get(key) is not None for key in
                                                 ("generationPower", "consumptionPower")):
                    self.save_power(db, int(scope), stamp(timestamp, zone), latest)
            elif endpoint == "device/latest":
                self.save_flow_power(db, pages[0][1])
            if through is not None:
                db.execute("""
                    INSERT INTO coverage VALUES (?, ?, ?, ?)
                    ON CONFLICT (endpoint, scope) DO UPDATE SET
                    through = greatest(coverage.through, excluded.through),
                    fetched_at = excluded.fetched_at
                """, [endpoint, scope, through, fetched])
            elif "startTimestamp" in request:
                db.execute("UPDATE coverage SET fetched_at=? WHERE endpoint=? AND scope=?",
                           [fetched, endpoint, scope])
        return rows if field else pages[0][1]

    def save_power(self, db, station, timestamp, row):
        production, consumption = (
            float(row[key]) * self.watts_per_unit / 1000
            if row.get(key) is not None else None
            for key in ("generationPower", "consumptionPower")
        )
        db.execute("""
            INSERT INTO power VALUES (?, ?, ?, ?)
            ON CONFLICT (station, stamp) DO UPDATE SET
                production = coalesce(excluded.production, power.production),
                consumption = coalesce(excluded.consumption, power.consumption)
        """, [station, timestamp, production, consumption])

    @staticmethod
    def flow_devices(db):
        return {serial: (station, zone) for serial, station, zone in db.execute("""
            SELECT d.serial, d.station, s.zone FROM devices d JOIN stations s ON s.id=d.station
            WHERE d.kind='INVERTER'
        """).fetchall()}

    def save_flow_power(self, db, payload, devices=None, counters_only=False):
        devices = devices if devices is not None else self.flow_devices(db)
        for item in payload.get("deviceDataList", []):
            device = devices.get(item.get("deviceSn"))
            if not device or item.get("collectionTime") is None:
                continue
            station, zone = device
            readings = {point.get("key"): point.get("value") for point in item.get("dataList", [])}

            def value(key):
                try:
                    return float(readings[key])
                except (KeyError, TypeError, ValueError):
                    return None

            timestamp = stamp(item["collectionTime"], zone)
            counters = [value(key) for key in (
                "DailyActiveProduction", "DailyConsumption", "DailyEnergyPurchased",
                "DailyGridFeedIn", "DailyChargingEnergy", "DailyDischargingEnergy")]
            if counters[0] is None:
                counters[0] = value("PVDailyPowerGenerationActive")
            if any(number is not None for number in counters):
                db.execute("""
                    INSERT INTO daily_counters VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT (station, serial, day) DO UPDATE SET
                        stamp=excluded.stamp, production=excluded.production,
                        consumption=excluded.consumption, grid_import=excluded.grid_import,
                        total_export=excluded.total_export, charge=excluded.charge,
                        discharge=excluded.discharge
                    WHERE excluded.stamp >= daily_counters.stamp
                """, [station, item["deviceSn"], local_date(timestamp, zone), timestamp, *counters])
            if counters_only:
                continue
            solar = value("TotalSolarPower")
            grid = value("TotalGridPower")
            battery = value("BatteryPower")
            ups = value("UPSLoadPower")
            consumption = value("TotalConsumptionPower")
            if all(number is None for number in (solar, grid, battery, ups, consumption)):
                continue
            home = max(0, consumption - ups) if consumption is not None and ups is not None else None
            db.execute("""
                INSERT INTO flow_power VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (station, serial, stamp) DO UPDATE SET
                    battery=coalesce(excluded.battery, flow_power.battery),
                    home=coalesce(excluded.home, flow_power.home),
                    grid=coalesce(excluded.grid, flow_power.grid),
                    solar=coalesce(excluded.solar, flow_power.solar),
                    ups=coalesce(excluded.ups, flow_power.ups)
            """, [station, item["deviceSn"], stamp(item["collectionTime"], zone),
                  battery, home, grid, solar, ups])

    def backfill_flow_power(self, db):
        existing = bool(db.execute("SELECT 1 FROM flow_power LIMIT 1").fetchone())
        if existing and db.execute("SELECT 1 FROM daily_counters LIMIT 1").fetchone():
            return
        devices = self.flow_devices(db)
        if not devices:
            return
        # Retain only the newest archived snapshot per local day when upgrading
        # an existing installation. Avoid replaying every upsert at startup.
        latest = {}
        with db.cursor() as archived, transaction(db):
            archived.execute("SELECT payload FROM archive WHERE endpoint='device/latest' ORDER BY fetched_at")
            while batch := archived.fetchmany(500):
                for (payload,) in batch:
                    data = json.loads(payload)
                    if not existing:
                        self.save_flow_power(db, data, devices)
                        continue
                    for item in data.get("deviceDataList", []):
                        serial = item.get("deviceSn")
                        if serial not in devices or item.get("collectionTime") is None:
                            continue
                        zone = devices[serial][1]
                        timestamp = stamp(item["collectionTime"], zone)
                        key = serial, local_date(timestamp, zone)
                        if key not in latest or timestamp >= latest[key][0]:
                            latest[key] = timestamp, item
            for _, item in latest.values():
                self.save_flow_power(db, {"deviceDataList": [item]}, devices, counters_only=True)

    def live_power(self, db, station):
        zone = db.execute("SELECT zone FROM stations WHERE id=?", [station]).fetchone()[0]
        self.collect(db, "station/latest", str(station), {"stationId": station}, zone=zone)
        serials = [row[0] for row in db.execute(
            "SELECT serial FROM devices WHERE station=? AND kind='INVERTER' ORDER BY serial", [station]
        ).fetchall()]
        for offset in range(0, len(serials), 10):
            group = serials[offset:offset + 10]
            self.collect(db, "device/latest", ",".join(group),
                         {"deviceList": group, "deviceType": "INVERTER"}, zone=zone)

    def inventory(self, db):
        stations = self.collect(db, "station/list", "", {}, "stationList", True)
        for station in stations:
            station_id = int(station.get("id") or station["stationId"])
            scope = str(station_id)
            request = {"stationId": station_id}
            detail = self.collect(db, "station/detail", scope, request)
            info = {**station, **detail}
            zone = info.get("regionTimezone") or (info.get("region") or {}).get("timezone")
            try:
                zone = ZoneInfo(zone or self.default_zone).key
            except ZoneInfoNotFoundError:
                zone = ZoneInfo(self.default_zone).key
            start = self.history_start or info.get("startOperatingTime")
            if not start:
                LOG.error("Station %s has no start date. Set HISTORY_START to include it.", scope)
                continue
            db.execute("INSERT OR REPLACE INTO stations VALUES (?, ?, ?, ?)",
                       [station_id, info.get("name") or scope, zone, stamp(start, zone)])
            devices = self.collect(db, "station/device", scope, {"stationIds": [station_id]},
                                   "deviceListItems", True)
            for device in devices:
                self.discover_device(db, device, station_id)
        if os.getenv("DEYE_BUSINESS_INVENTORY") == "1":
            devices = self.collect(db, "device/list", "", {}, "deviceList", True)
            for device in devices:
                if db.execute("SELECT 1 FROM devices WHERE serial=? AND kind=?",
                              [device["deviceSn"], device.get("deviceType") or "INVERTER"]).fetchone():
                    continue
                self.discover_device(db, device, None)

    def discover_device(self, db, device, station_id):
        serial = device["deviceSn"]
        kind = device.get("deviceType") or "INVERTER"
        request = {"deviceSn": serial, "deviceType": kind}
        existing = db.execute("SELECT points FROM devices WHERE serial=? AND kind=?",
                              [serial, kind]).fetchone()
        points = existing[0] if existing else "[]"
        try:
            metadata = self.collect(db, "device/measurePoints", f"{kind}:{serial}", request)
            points = json.dumps(metadata["measurePoints"])
        except (RuntimeError, KeyError) as error:
            if isinstance(error, DeyeAPIError) and error.code == "2104005":
                LOG.warning("Skipping measurement-point discovery for %s: device not supported", serial)
            else:
                LOG.warning("No measurement-point catalog retrieved for %s", serial, exc_info=True)
        db.execute("INSERT OR REPLACE INTO devices VALUES (?, ?, ?, ?)",
                   [serial, kind, station_id, points])

    def intervals(self, db, endpoint, scope, request, first, end, zone, *,
                  field=None, paginated=False, repair=False):
        if not repair:
            checkpoint = db.execute("SELECT through FROM coverage WHERE endpoint=? AND scope=?",
                                    [endpoint, scope]).fetchone()
            if checkpoint:
                first = max(first, checkpoint[0] - self.overlap)
        while first < end:
            through = min(first + self.window, end)
            self.collect(db, endpoint, scope,
                         {**request, "startTimestamp": first, "endTimestamp": through},
                         field, paginated, through if not repair else None, zone)
            first = through
            yield

    def sync(self, db, station_id=None, interval=None, reports=False, latest=False):
        stations = db.execute("""
            SELECT id, zone, first_stamp FROM stations WHERE ? IS NULL OR id=?
            ORDER BY id
        """, [station_id, station_id]).fetchall()
        if station_id is None and self.history_start:
            stations.append((None, self.default_zone, stamp(self.history_start, self.default_zone)))
        failures = []
        for station, zone, first in stations:
            start, end = interval or (first, int(time.time()))
            request = {"stationId": station}
            scope = str(station)
            streams, snapshots, historical = [], [], []
            if station is not None:
                streams = [(POWER, scope, request, "stationDataItems", False),
                           ("station/alertList", scope, request, "stationAlertItems", True)]
                snapshots = [("station/latest", scope, request)]
                historical = [("station/history", scope, request)]
            devices = db.execute("SELECT serial, kind, points FROM devices WHERE station IS NOT DISTINCT FROM ?",
                                 [station]).fetchall()
            by_kind = {}
            for serial, kind, points in devices:
                device = {"deviceSn": serial, "deviceType": kind}
                device_scope = f"{kind}:{serial}"
                alert_request = {"deviceSn": serial} if kind == "COLLECTOR" else device
                streams.append(("device/alertList", device_scope, alert_request, "alertList", True))
                if json.loads(points):
                    measurement_request = {**device, "measurePoints": json.loads(points)}
                    streams.append(("device/historyRaw", device_scope,
                                    measurement_request, None, False))
                    historical.append(("device/history", device_scope, measurement_request))
                by_kind.setdefault(kind, []).append(serial)
            for kind, serials in by_kind.items():
                for offset in range(0, len(serials), 10):
                    group = serials[offset:offset + 10]
                    snapshots.append(("device/latest", ",".join(group),
                                      {"deviceList": group, "deviceType": kind}))
            if reports or interval:
                for endpoint, target, body in historical:
                    try:
                        yield from self.reports(db, endpoint, target, body, start, end, zone,
                                                repair=interval is not None)
                    except Exception:
                        LOG.exception("Report sync failed for %s (%s)", target, endpoint)
                        failures.append(endpoint)
            if reports:
                continue
            if interval is None:
                for endpoint, target, body in snapshots:
                    try:
                        self.collect(db, endpoint, target, body, zone=zone)
                    except Exception:
                        LOG.exception("Snapshot failed for %s", target)
                        failures.append(endpoint)
                    yield
            if latest:
                start = max(start, end - self.window)
            for endpoint, target, body, field, paginate in streams:
                try:
                    yield from self.intervals(db, endpoint, target, body, start, end, zone,
                                              field=field, paginated=paginate,
                                              repair=latest or interval is not None)
                except Exception as error:
                    if (endpoint == "device/alertList" and target.startswith("COLLECTOR:")
                            and isinstance(error, DeyeAPIError)
                            and error.code in ("2101040", "2104005")):
                        LOG.warning("Skipping device alerts for %s: %s", target, error)
                        continue
                    LOG.exception("Sync failed for %s (%s)", target, endpoint)
                    failures.append(endpoint)
        if failures:
            raise RuntimeError("Failed streams: " + ", ".join(sorted(set(failures))))

    def reports(self, db, endpoint, scope, request, start, end, zone, *, repair):
        checkpoint = db.execute("SELECT through FROM coverage WHERE endpoint=? AND scope=?",
                                [endpoint, scope]).fetchone()
        day = local_date(checkpoint[0] if checkpoint and not repair else start, zone)
        today = local_date(time.time(), zone)
        stop = min(today, local_date(end - 1, zone) + timedelta(days=1))
        while day < stop:
            next_day = day + timedelta(days=1)
            self.collect(db, endpoint, scope,
                         {**request, "granularity": 1, "startAt": day.isoformat(),
                          "endAt": day.isoformat()},
                         through=None if repair else stamp(next_day.isoformat(), zone))
            day = next_day
            yield
