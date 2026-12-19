import threading
import time
import unittest
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import duckdb
from werkzeug.security import generate_password_hash

from pipeline import store
from pipeline.collector import Collector, POWER
from pipeline.energy import flow_energy
from pipeline.scheduler import Scheduler
from pipeline.source import DeyeAPIError, Source
from pipeline.web import Service, create_app, daily_readings, energy_totals, flow_snapshot


class DeyeFixture:
    def __init__(self):
        self.calls = []
        self.failure = None

    def fetch(self, endpoint, body):
        self.calls.append((endpoint, body))
        if self.failure == (endpoint, body.get("page")):
            raise RuntimeError("Simulated upstream failure")
        items = {
            "station/list": {"stationList": [{"id": 7, "name": "Roof"}], "total": 1},
            "station/detail": {"region": {"timezone": "Europe/Bucharest"},
                               "startOperatingTime": "2026-12-01T00:00:00"},
            "station/device": {"deviceListItems": [{"deviceSn": "example", "deviceType": "INVERTER"}],
                               "total": 1},
            "device/measurePoints": {"measurePoints": ["SOC"]},
            "device/historyRaw": {"dataList": [{"time": body.get("startTimestamp"),
                                               "itemList": [{"SOC": "42"}]}]},
            "station/alertList": {"stationAlertItems": [], "total": 0},
            "station/latest": {"lastUpdateTime": "2026-12-01T10:00:00+02:00",
                               "generationPower": 2000, "consumptionPower": 750},
            "device/latest": {"deviceDataList": [{"deviceSn": "example",
                "collectionTime": "2026-12-01T10:00:00+02:00", "dataList": [
                    {"key": key, "value": value} for key, value in {
                        "TotalSolarPower": "2000", "TotalGridPower": "-250",
                        "BatteryPower": "100", "UPSLoadPower": "400",
                        "TotalConsumptionPower": "750", "SOC": "50",
                    }.items()]}]},
            "device/alertList": {"alertList": [], "total": 0},
            POWER: {"stationDataItems": [{
                "timeStamp": body.get("startTimestamp"),
                "generationPower": 1500, "consumptionPower": 2500,
            }]},
        }
        return {"success": True, **items.get(endpoint, {})}


class PipelineTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        home = Path(self.temp.name)
        self.db_path = home / "live.duckdb"
        database_path = patch.object(store, "DB", self.db_path)
        database_path.start()
        self.addCleanup(database_path.stop)
        self.backup_path = home / "backups"
        self.db = duckdb.connect(str(self.db_path))
        self.addCleanup(self.db.close)
        self.db.execute(store.SCHEMA)
        self.source = DeyeFixture()
        self.collector = Collector(self.source)
        self.collector.inventory(self.db)

    def test_flow_snapshot_uses_latest_station_inverter_readings(self):
        def payload(serial, solar, grid, battery, ups, consumption, soc):
            readings = {
                "TotalSolarPower": solar, "TotalGridPower": grid,
                "BatteryPower": battery, "UPSLoadPower": ups,
                "TotalConsumptionPower": consumption, "SOC": soc,
            }
            return {"deviceDataList": [{"deviceSn": serial, "collectionTime": 1796715787,
                                        "dataList": [{"key": key, "value": str(value)}
                                                     for key, value in readings.items()]}]}

        store.archive(self.db, "device/latest", "example", {},
                      payload("example", 500, 100, 50, 300, 400, 40), 10)
        store.archive(self.db, "device/latest", "example", {},
                      payload("example", 1108, 13, -492, 558, 568, 47), 20)
        self.db.execute("INSERT INTO stations VALUES (8, 'Other', 'Europe/Bucharest', 0)")
        self.db.execute("INSERT INTO devices VALUES ('other', 'INVERTER', 8, '[]')")
        store.archive(self.db, "device/latest", "other", {},
                      payload("other", 9000, 9000, 9000, 9000, 9000, 99), 30)
        flow = flow_snapshot(self.db, 7, "Europe/Bucharest")
        self.assertEqual(flow, {
            "solar": 1108, "grid": 13, "battery": -492, "battery_soc": 47,
            "ups": 558, "home": 10, "stamp": 1796715787, "fetched_at": 20,
        })
        self.collector.backfill_flow_power(self.db)
        self.assertEqual(self.db.execute("""
            SELECT battery, home, grid, solar, ups FROM flow_power
            WHERE station=7 ORDER BY stamp DESC LIMIT 1
        """).fetchone(), (-492, 10, 13, 1108, 558))
        self.assertEqual(self.db.execute("SELECT count(*) FROM flow_power WHERE station=8")
                         .fetchone()[0], 1)

    def test_collection_checkpoints_and_private_chart(self):
        first = self.db.execute("SELECT first_stamp FROM stations").fetchone()[0]
        request = {"stationId": 7}
        arguments = (self.db, POWER, "7", request)
        list(self.collector.intervals(*arguments, first, first + 3600, "Europe/Bucharest",
                                      field="stationDataItems"))
        list(self.collector.intervals(*arguments, first, first + 5400, "Europe/Bucharest",
                                      field="stationDataItems"))
        self.assertEqual(self.source.calls[-1][1]["startTimestamp"], first + 3000)
        self.assertEqual(self.db.execute("SELECT through FROM coverage").fetchone()[0],
                         first + 5400)
        self.assertEqual(self.db.execute("SELECT production, consumption FROM power LIMIT 1")
                         .fetchone(), (1.5, 2.5))

        service = Service.__new__(Service)
        service.db = self.db
        service.jobs_lock = threading.Lock()
        service.wake = threading.Event()
        client = create_app(service, start=False).test_client()
        self.assertEqual(client.get("/api/archive").status_code, 401)
        for username, can_refetch in (("reader", False), ("alice", True), ("bob", True)):
            self.db.execute("INSERT INTO users VALUES (?, ?, true, ?)",
                            [username, generate_password_hash("test password"), can_refetch])

        def login(name):
            self.assertEqual(client.post("/api/login", json={"user": name, "password": "test password"})
                             .status_code, 200)

        def refetch():
            return client.post("/api/stations/7/refetch", json={})

        login("reader")
        store.archive(self.db, "station/detail", "7", {}, {"station": {"installedCapacity": 10}}, 9999999999)
        self.assertEqual(client.get("/api/stations").json["stations"][0]["capacity_kw"], 10)
        source_count = len(self.source.calls)
        chart = client.get(f"/api/stations/7/power?start={first}&end={first + 5400}")
        self.assertEqual(chart.json["points"][0], [first, 1.5, 2.5])
        self.db.executemany("INSERT INTO power VALUES (7, ?, ?, ?)", [
            (first + 1, 4, 1), (first + 2, None, 8), (first + 5400, 100, 100),
        ])
        chart = client.get(f"/api/stations/7/power?start={first}&end={first + 5400}")
        self.assertEqual(chart.json["stats"], {
            "average_production": 2.75, "peak_production": 4,
            "average_consumption": 3.125, "peak_consumption": 8,
            "average_delta": 1.0, "paired_readings": 3,
        })
        empty = client.get(f"/api/stations/7/power?start={first + 5500}&end={first + 5600}")
        self.assertIsNone(empty.json["stats"]["peak_production"])
        self.assertEqual(empty.json["stats"]["paired_readings"], 0)
        self.db.executemany("INSERT INTO power VALUES (?, ?, ?, ?)", [
            (7, first - 1, 0, None),
            (7, first + 86400, None, None),
            (8, first + 86400, 2, 1),
            (7, first + 31 * 86400, None, 1),
        ])
        chart = client.get(f"/api/stations/7/power?start={first}&end={first + 5400}")
        self.assertEqual(chart.json["pagination"], {
            "previous_day": True, "next_day": False,
            "previous_month": True, "next_month": True,
        })
        self.assertGreater(len(client.get("/api/archive").json), 0)
        self.assertEqual(len(self.source.calls), source_count)
        self.assertEqual(refetch().status_code, 403)

        login("alice")
        first_job = refetch().json["id"]
        self.assertEqual(refetch().json["id"], first_job)
        self.assertEqual(refetch().status_code, 429)
        login("bob")
        self.assertEqual(refetch().json["id"], first_job)

    def test_energy_totals_clip_segments_and_skip_gaps(self):
        self.db.executemany("INSERT INTO power VALUES (?, ?, ?, ?)", [
            (7, 1000, 0, 3), (7, 1600, 6, 3),
            (7, 2800, 20, 20), (7, 3400, 20, None),
            (8, 1600, 100, 100),
        ])
        totals = energy_totals(self.db, 7, 1300, 2800)
        self.assertEqual({key: totals[key] for key in
                          ("production", "consumption", "delta", "direct_solar_use", "surplus")}, {
            "production": 0.375, "consumption": 0.25, "delta": 0.125,
            "direct_solar_use": 0.25, "surplus": 0.125,
        })
        self.assertIsNone(totals["savings"])
        empty = energy_totals(self.db, 7, 1700, 2700)
        self.assertIsNone(empty["production"])
        self.assertIsNone(empty["direct_solar_use"])
        self.assertIsNone(empty["battery_solar_use"])
        self.assertIsNone(empty["savings"])
        self.assertIsNone(energy_totals(self.db, 7, 2800, 3400)["delta"])
        self.assertIsNone(energy_totals(self.db, 7, 2800, 3400)["savings"])
        self.assertIsNone(energy_totals(self.db, 7, 2800, 3400)["surplus"])
        self.assertAlmostEqual(energy_totals(self.db, 7, 1000, 1600)["direct_solar_use"], 0.375)
        self.assertAlmostEqual(energy_totals(self.db, 7, 1000, 1600)["surplus"], 0.125)

    def test_solar_battery_credit_carries_across_intervals_and_excludes_grid_charge(self):
        samples = [
            (0, -1000, 0, 2000, 1000), (600, -1000, 0, 2000, 1000),
            (601, 1000, 0, 0, 1000), (1201, 1000, 0, 0, 1000),
            (1202, -1000, 2000, 0, 1000), (1802, -1000, 2000, 0, 1000),
            (1803, 1000, 0, 0, 1000), (2403, 1000, 0, 0, 1000),
            (2404, 0, -1000, 2000, 1000), (3004, 0, -1000, 2000, 1000),
        ]
        self.db.executemany("INSERT INTO flow_power VALUES (7, 'example', ?, ?, 0, ?, ?, ?)",
                            samples)
        with patch.dict("os.environ", {"BATTERY_ROUND_TRIP_EFFICIENCY": "0.9"}):
            charge = flow_energy(self.db, 7, 0, 601)
            self.db.execute("INSERT INTO power VALUES (7,601,0,1), (7,1201,0,1)")
            partial = energy_totals(self.db, 7, 601, 901)
            self.assertAlmostEqual(partial["savings"], 300 / 3600)
            later = flow_energy(self.db, 7, 601, 1201)
            grid_charge = flow_energy(self.db, 7, 1202, 1802)
            grid_charged = flow_energy(self.db, 7, 1803, 2403)
            exported = flow_energy(self.db, 7, 2404, 3004)
        self.assertAlmostEqual(charge["solar_to_battery"], 1 / 6, places=3)
        self.assertAlmostEqual(later["battery_solar_use"], 0.15, places=3)
        self.assertAlmostEqual(grid_charged["battery_solar_use"], 0)
        self.assertAlmostEqual(exported["grid_export"], 1 / 6, places=3)
        def link(result, source, target):
            return next((row["value"] for row in result["flow_links"]
                         if row["source"] == source and row["target"] == target), 0)
        self.assertAlmostEqual(link(charge, "solar", "home"), 1 / 6, places=3)
        self.assertAlmostEqual(link(charge, "solar", "battery"), 0.15, places=3)
        self.assertAlmostEqual(link(charge, "battery", "stored"), 0.15, places=3)
        self.assertAlmostEqual(link(later, "prior_solar", "battery"), 0.15, places=3)
        self.assertAlmostEqual(link(later, "battery", "home"), 1 / 6, places=3)
        self.assertAlmostEqual(link(grid_charge, "grid", "battery"), 0.15, places=3)
        self.assertAlmostEqual(link(exported, "solar", "export"), 1 / 6, places=3)

    def test_reversal_is_additive_and_matches_sankey(self):
        # Actual 19 December transition, with a grid direction change added.
        self.db.executemany("INSERT INTO flow_power VALUES (7, 'example', ?, ?, ?, ?, ?, ?)", [
            (0, -232, 1, -8, 813, 561), (900, 202, 1, 18, 374, 610),
        ])
        whole = energy_totals(self.db, 7, 0, 900)
        splits = [energy_totals(self.db, 7, a, b) for a, b in [(0, 450), (450, 900)]]
        for field in ("savings", "solar_to_battery", "battery_solar_use", "charge",
                      "discharge", "grid_import", "total_export", "residual", "flow_seconds"):
            self.assertAlmostEqual(whole[field], sum(part[field] for part in splits), msg=field)
        self.assertAlmostEqual(whole["charge"], 0.232 ** 2 / (2 * 0.434) / 4)
        self.assertAlmostEqual(whole["total_export"], 0.008 ** 2 / (2 * 0.026) / 4)
        self.assertGreater(whole["battery_solar_use"], 0)
        self.assertAlmostEqual(whole["flow_production"], sum(
            link["value"] for link in whole["flow_links"] if link["source"] == "solar"))
        self.assertAlmostEqual(whole["flow_consumption"], sum(
            link["value"] for link in whole["flow_links"] if link["target"] == "home"))

    def test_daily_counter_upgrade_and_local_day(self):
        zone = "Europe/Bucharest"
        midnight = 1797631200
        self.db.execute("INSERT INTO flow_power VALUES (7, 'example', 1, 0, 0, 0, 0, 0)")
        for offset, value in [(100, 8), (10, 2), (-10, 17)]:
            payload = {"deviceDataList": [{"deviceSn": "example", "collectionTime": midnight + offset,
                       "dataList": [{"key": "DailyConsumption", "value": str(value)}]}]}
            store.archive(self.db, "device/latest", "example", {}, payload, 1000 - offset)
        self.collector.backfill_flow_power(self.db)
        self.collector.backfill_flow_power(self.db)
        self.assertIsNone(daily_readings(self.db, 7, midnight, midnight + 3600, zone))
        counters = daily_readings(self.db, 7, midnight, midnight + 86400, zone)
        self.assertEqual(counters["consumption"], 8)
        self.assertIsNone(counters["charge"])
        self.assertEqual(self.db.execute("SELECT count(*) FROM daily_counters").fetchone()[0], 2)

    def test_page_failure_keeps_checkpoint_unadvanced(self):
        original = self.source.fetch

        def multi_page(endpoint, body):
            if endpoint == "station/alertList" and body["page"] == 1:
                return {"stationAlertItems": [{"id": 1}], "total": 2}
            return original(endpoint, body)

        self.source.fetch = multi_page
        self.source.failure = ("station/alertList", 2)
        with self.assertRaises(RuntimeError):
            self.collector.collect(self.db, "station/alertList", "7", {}, "stationAlertItems",
                                   paginated=True, through=60)
        self.assertEqual(self.db.execute("SELECT count(*) FROM coverage").fetchone()[0], 0)
        self.assertEqual(self.db.execute("SELECT count(*) FROM archive WHERE endpoint=?",
                                        ["station/alertList"]).fetchone()[0], 0)

    def test_live_refresh_reuses_fresh_cache_and_does_not_consume_refetch_quota(self):
        service = Service.__new__(Service)
        service.db = self.db
        service.jobs_lock = threading.Lock()
        service.wake = threading.Event()
        client = create_app(service, start=False).test_client()
        self.db.execute("INSERT INTO users VALUES (?, ?, true, false)",
                        ["reader", generate_password_hash("test password")])
        self.assertEqual(client.post("/api/login", json={"user": "reader", "password": "test password"})
                         .status_code, 200)

        now = int(time.time())
        with patch("time.time", return_value=now):
            requested = client.post("/api/stations/7/live", json={})
            self.assertEqual(requested.status_code, 202)
            job_id = requested.json["id"]
            self.assertEqual(client.post("/api/stations/7/live", json={}).json["id"], job_id)
            self.assertEqual(service.take(self.db, "live")[0], job_id)
            self.collector.live_power(self.db, 7)
            service.finish(self.db, job_id, "completed")
            self.assertEqual(client.get(f"/api/jobs/{job_id}").json["state"], "completed")
            self.assertIsNone(client.post("/api/stations/7/live", json={}).json["id"])
            self.assertEqual(self.db.execute("SELECT production, consumption FROM power")
                             .fetchone(), (2, 0.75))
            self.assertEqual(flow_snapshot(self.db, 7, "Europe/Bucharest")["home"], 350)
            self.assertEqual(self.db.execute("SELECT count(*) FROM archive WHERE endpoint='device/latest'")
                             .fetchone()[0], 1)
            self.assertEqual(self.db.execute("SELECT count(*) FROM refetch_requests").fetchone()[0], 0)
            self.db.execute("UPDATE archive SET fetched_at=? WHERE endpoint='device/latest'", [now - 6])
            stale_flow_job = client.post("/api/stations/7/live", json={}).json["id"]
            self.assertIsNotNone(stale_flow_job)
            service.finish(self.db, stale_flow_job, "completed")
        calls = len(self.source.calls)
        chart = client.get("/api/stations/7/power?start=2026-12-01&end=2026-12-02")
        self.assertEqual(chart.status_code, 200)
        self.assertEqual(chart.json["latest"], {
            "stamp": 1796112000, "production": 2, "consumption": 0.75, "delta": 1.25,
        })
        self.assertEqual(chart.json["raw_points"], [[1796112000, 0.1, 0.35, -0.25, 2.0, 0.4]])
        self.assertEqual(len(self.source.calls), calls)
        with patch("time.time", return_value=now + 60):
            self.assertNotEqual(client.post("/api/stations/7/live", json={}).json["id"], job_id)

    def test_login_survives_app_restart_with_the_same_volume(self):
        service = Service.__new__(Service)
        service.db = self.db
        self.db.execute("INSERT INTO users VALUES (?, ?, true, false)",
                        ["reader", generate_password_hash("test password")])
        with patch.dict("os.environ", {"SESSION_SECRET": ""}):
            first = create_app(service, start=False).test_client()
            login = first.post("/api/login", json={"user": "reader", "password": "test password"})
            self.assertEqual(login.status_code, 200)
            restarted = create_app(service, start=False).test_client()
            restarted.set_cookie("session", first.get_cookie("session").value)
            self.assertEqual(restarted.get("/api/stations").status_code, 200)

    def test_scheduled_collection_archives_all_monitoring_streams(self):
        first = self.db.execute("SELECT first_stamp FROM stations").fetchone()[0]
        with patch("pipeline.collector.time.time", return_value=first + 90000):
            list(self.collector.sync(self.db))
            list(self.collector.sync(self.db, reports=True))
        endpoints = {row[0] for row in self.db.execute("SELECT DISTINCT endpoint FROM archive").fetchall()}
        self.assertEqual(endpoints, {
            "station/list", "station/detail", "station/device", "device/measurePoints",
            "station/latest", "device/latest", POWER, "device/historyRaw",
            "station/alertList", "device/alertList", "station/history", "device/history",
        })
        self.assertEqual(self.db.execute("SELECT through FROM coverage WHERE endpoint='device/historyRaw'")
                         .fetchone()[0], first + 90000)

    def test_deye_environment_credentials_override_file_and_work_without_it(self):
        credentials = Path(self.temp.name) / "deye.json"
        credentials.write_text('{"appId":"file","appSecret":"file-secret",'
                               '"email":"file@example.test","password":"file-password"}')
        with patch.dict("os.environ", {"DEYE_SECRET_FILE": str(credentials),
                                      "DEYE_USERNAME": "env-user", "DEYE_PASSWORD_SHA256": "env-hash",
                                      "DEYE_COMPANY_ID": "42"}, clear=True):
            source = Source()
            with patch.object(source, "_post", return_value={"accessToken": "issued-token"}) as post:
                source.authenticate()
            post.assert_called_once_with("account/token?appId=file", {
                "appSecret": "file-secret", "username": "env-user",
                "password": "env-hash", "companyId": 42,
            })
        with patch.dict("os.environ", {"DEYE_SECRET_FILE": str(credentials.parent / "missing"),
                                      "DEYE_CREDENTIALS_JSON": '{"accessToken":"json-token"}'}, clear=True):
            source = Source()
            source.authenticate()
            self.assertEqual(source.token, "json-token")
            with patch.dict("os.environ", {"DEYE_ACCESS_TOKEN": "override-token"}):
                source.authenticate()
                self.assertEqual(source.token, "override-token")

    def test_collector_without_device_alerts_does_not_fail_station_sync(self):
        serial = "example-collector"
        self.db.execute("INSERT INTO devices VALUES (?, 'COLLECTOR', 7, '[]')", [serial])
        first = self.db.execute("SELECT first_stamp FROM stations WHERE id=7").fetchone()[0]
        original_fetch = self.source.fetch

        def fetch(endpoint, body):
            if endpoint == "device/alertList" and body.get("deviceSn") == serial:
                self.assertNotIn("deviceType", body)
                raise DeyeAPIError(endpoint, "2101040", "device not found")
            return original_fetch(endpoint, body)

        with patch.object(self.source, "fetch", side_effect=fetch), \
                patch("pipeline.collector.time.time", return_value=first + 900), \
                self.assertLogs("pipeline.collector", level="WARNING") as logs:
            list(self.collector.sync(self.db))
        self.assertIn("Skipping device alerts", logs.output[0])
        self.assertIsNone(logs.records[0].exc_info)
        self.assertEqual(self.db.execute("SELECT count(*) FROM archive WHERE endpoint='station/alertList'")
                         .fetchone()[0], 1)

    def test_device_without_measurement_catalog_remains_in_inventory(self):
        source = Source()
        source.token = "fixture-token"
        source.expires = float("inf")
        payload = b'{"success":false,"code":"2104005","msg":"device not supported"}'
        with patch("pipeline.source.urlopen", return_value=BytesIO(payload)), \
                self.assertLogs("pipeline.collector", level="INFO") as logs:
            Collector(source).discover_device(self.db, {"deviceSn": "example-unsupported"}, 7)
        self.assertIn("device not supported", logs.output[0])
        self.assertIsNone(logs.records[0].exc_info)
        self.assertEqual(self.db.execute("SELECT points FROM devices WHERE serial=?",
                                        ["example-unsupported"]).fetchone()[0], "[]")

    def test_scheduler_queues_startup_jobs_then_observes_each_cadence(self):
        service = Service.__new__(Service)
        service.db = self.db
        service.jobs_lock = threading.Lock()
        service.wake = threading.Event()
        client = create_app(service, start=False).test_client()
        token = Path(self.temp.name) / "backup-token"
        token.write_text("test-token")
        headers = {"Authorization": "Bearer test-token"}

        def request(route, method):
            response = client.open(route, method=method, headers=headers)
            self.assertIn(response.status_code, (200, 202))
            return response.json

        with patch.dict("os.environ", {"BACKUP_TOKEN_FILE": str(token), "BACKUP_TOKEN": "env-token",
                                      "LIVE_SYNC_SECONDS": "900", "DAILY_SYNC_SECONDS": "86400"}):
            scheduler = Scheduler()
            headers["Authorization"] = "Bearer env-token"
            scheduler.request = request
            self.assertEqual(client.post("/internal/sync/telemetry").status_code, 401)
            scheduler.tick(100)
            inventory = service.take(self.db, "inventory")[0]
            telemetry = service.take(self.db, "telemetry")[0]
            self.assertEqual(request("/internal/sync/telemetry", "POST")["id"], telemetry)
            self.assertEqual(client.get(f"/api/jobs/{telemetry}").status_code, 401)
            service.finish(self.db, inventory, "completed")
            service.finish(self.db, telemetry, "completed")
            scheduler.tick(899)
            self.assertIsNone(service.take(self.db, "telemetry"))
            scheduler.tick(900)
            self.assertNotEqual(service.take(self.db, "telemetry")[0], telemetry)
            self.assertIsNone(service.take(self.db, "inventory"))
            scheduler.tick(86400)
            self.assertNotEqual(service.take(self.db, "inventory")[0], inventory)

    def test_backup_restore_preserves_checkpoints_and_quarantines(self):
        self.db.execute("INSERT INTO coverage VALUES ('test', '7', 123, 123)")
        with patch.object(store, "DB", self.db_path), patch.object(store, "BACKUPS", self.backup_path):
            with self.db.cursor() as cursor:
                filename = store.backup(cursor)
            self.db.execute("UPDATE coverage SET through=456")
            self.db.close()
            quarantine = store.restore(self.backup_path / filename)
            with duckdb.connect(str(self.db_path)) as restored:
                self.assertEqual(restored.execute("SELECT through FROM coverage").fetchone()[0], 123)
            with duckdb.connect(str(quarantine / self.db_path.name)) as quarantined:
                self.assertEqual(quarantined.execute("SELECT through FROM coverage").fetchone()[0], 456)

    def test_backup_request_returns_while_verification_runs(self):
        service = Service.__new__(Service)
        service.db = self.db
        service.jobs_lock = threading.Lock()
        service.wake = threading.Event()
        token = Path(self.temp.name) / "backup-token"
        token.write_text("test-token")
        verify_started = threading.Event()
        release_verification = threading.Event()
        verified = store.verify

        def delayed_verify(path):
            verify_started.set()
            if not release_verification.wait(5):
                raise RuntimeError("Backup verification was not released")
            return verified(path)

        with patch.dict("os.environ", {"BACKUP_TOKEN_FILE": str(token)}), \
                patch.object(store, "BACKUPS", self.backup_path), \
                patch.object(store, "verify", delayed_verify):
            app = create_app(service, start=False)
            client = app.test_client()
            self.assertEqual(client.post("/internal/backup").status_code, 401)
            headers = {"Authorization": "Bearer test-token"}
            response = client.post("/internal/backup", headers=headers)
            self.assertEqual(response.status_code, 202)
            job_id = response.json["id"]

            def worker():
                with self.db.cursor() as cursor:
                    job = service.take(cursor, "backup")
                    service.finish(cursor, job[0], "completed", store.backup(cursor))

            thread = threading.Thread(target=worker)
            thread.start()
            try:
                self.assertTrue(verify_started.wait(5))
                self.assertEqual(client.get(f"/api/jobs/{job_id}", headers=headers).json["state"],
                                 "running")
                self.db.execute("INSERT INTO coverage VALUES ('test', '7', 123, 123)")
            finally:
                release_verification.set()
                thread.join(5)
            status = client.get(f"/api/jobs/{job_id}", headers=headers).json
            self.assertEqual(status["state"], "completed")
            with duckdb.connect(str(self.backup_path / status["detail"]), read_only=True) as snapshot:
                self.assertEqual(snapshot.execute("SELECT count(*) FROM coverage").fetchone()[0], 0)


if __name__ == "__main__":
    unittest.main()
