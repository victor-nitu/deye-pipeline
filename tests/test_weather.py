import unittest
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from pipeline.weather import estimate, MODELS


class WeatherTests(unittest.TestCase):
    def setUp(self):
        self.zone = ZoneInfo("Europe/Bucharest")
        self.start = datetime(2026, 3, 29, tzinfo=self.zone)
        first = int((self.start - timedelta(days=3)).timestamp())
        end = int((self.start + timedelta(days=1)).timestamp())
        stamps = list(range(first + 3600, end + 1, 3600))
        self.hourly = {"time": stamps}
        for index, key in enumerate(MODELS, 1):
            self.hourly["shortwave_radiation_" + key] = [100 * index] * len(stamps)
            self.hourly["sunshine_duration_" + key] = [900 * index] * len(stamps)

    def test_local_day_and_model_mean(self):
        result = estimate(self.hourly, self.zone, self.start.date(), 10, [])
        day = result["days"][0]
        self.assertEqual(len(day["hours"]), 23)
        self.assertEqual(day["hours"][0]["stamp"], self.start.timestamp())
        self.assertEqual(day["sun"], 11.5)
        self.assertEqual(day["peak"], 200)
        self.assertAlmostEqual(day["energy"], 23 * 1.6)
        self.assertEqual(len(day["providers"]), 3)

    def test_missing_data_excludes_model_and_calibration_uses_median(self):
        self.hourly["sunshine_duration_icon_seamless"][-1] = None
        counters = [(d.date(), value, d.replace(hour=23).timestamp())
                    for d, value in [(self.start - timedelta(days=i), val)
                                     for i, val in enumerate([24, 24, 80], 1)]]
        result = estimate(self.hourly, self.zone, self.start.date(), 10, counters)
        day = result["days"][0]
        self.assertEqual(result["calibration_days"], 3)
        self.assertAlmostEqual(result["factor"], 5)
        self.assertEqual(len(day["providers"]), 2)
        self.assertEqual(day["peak"], 250)
        self.assertAlmostEqual(day["energy"], 23 * 1.25)

    def test_empty_forecast_is_not_zero_production(self):
        with self.assertRaises(ValueError):
            estimate({"time": []}, self.zone, self.start.date(), 10, [])

    def test_day_ahead_learning_excludes_revisions_and_incomplete_days(self):
        import duckdb
        from pipeline.store import SCHEMA
        from pipeline.weather import save_snapshot, scorecard
        with duckdb.connect() as db:
            db.execute(SCHEMA)
            today = self.start.date()
            yesterday = today - timedelta(days=1)
            issued = yesterday - timedelta(days=1)
            def snapshot(day, hour, energies):
                stamp = int(datetime.combine(day, self.start.time(), self.zone).replace(hour=hour).timestamp())
                save_snapshot(db, 7, stamp, day, [{
                    "date": yesterday.isoformat(), "energy": sum(energies)/len(energies),
                    "providers": [{"name": n, "energy": e} for n, e in zip(MODELS.values(), energies)],
                }])
            snapshot(issued, 10, [2, 2, 2])
            snapshot(issued, 21, [0, 1, 4])
            snapshot(issued, 22, [6, 6])
            snapshot(yesterday, 19, [0, 0, 0])
            db.execute("INSERT INTO daily_counters VALUES (7,'inv',?,?,0,0,0,0,0,0)",
                       [yesterday, int(self.start.timestamp())-14400])
            self.assertFalse(scorecard(db, 7, self.zone, today)["history"])
            db.execute("UPDATE daily_counters SET stamp=?", [int(self.start.timestamp())-600])
            scores = scorecard(db, 7, self.zone, today)
            self.assertEqual(len(scores["history"]), 1)
            self.assertEqual(list(scores["errors"].values()), [0, 1, 4])
            weights = scores["weights"]
            self.assertAlmostEqual(sum(weights.values()), 1)
            self.assertGreater(weights["DWD ICON"], weights["NOAA GFS"])
            self.assertFalse(scorecard(db, 8, self.zone, today)["history"])
            self.assertFalse(scorecard(db, 7, self.zone, today + timedelta(days=31))["history"])
            day = estimate(self.hourly, self.zone, today, 10, [], weights)["days"][0]
            self.assertLess(day["peak"], 200)
            self.assertAlmostEqual(day["energy"], sum(p["energy"]*p["weight"] for p in day["providers"]))
