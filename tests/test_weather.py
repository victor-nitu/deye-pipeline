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
