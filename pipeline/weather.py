"""Station-local solar forecast from three independent numerical weather models."""
import json
import math
import threading
import time
from collections import defaultdict
from datetime import datetime, timedelta
from statistics import median, mean
from urllib.parse import urlencode
from urllib.request import urlopen
from zoneinfo import ZoneInfo

MODELS = {"icon_seamless": "DWD ICON", "gfs_seamless": "NOAA GFS", "ecmwf_ifs025": "ECMWF IFS"}
_cache = {}
_lock = threading.Lock()


def fetch(lat, lon):
    query = urlencode(dict(latitude=round(lat, 2), longitude=round(lon, 2),
                           hourly="shortwave_radiation,sunshine_duration",
                           models=",".join(MODELS), timeformat="unixtime",
                           past_days=15, forecast_days=7))
    with urlopen("https://api.open-meteo.com/v1/forecast?" + query, timeout=10) as response:
        return json.load(response)["hourly"]


def estimate(hourly, zone, today, capacity, counters):
    # Both hourly variables refer to the preceding hour. Group by interval
    # start in station time, including on 23/25-hour clock-change days.
    grouped = defaultdict(lambda: defaultdict(list))
    for index, end in enumerate(hourly["time"]):
        stamp = end - 3600
        day = datetime.fromtimestamp(stamp, zone).date()
        for model, label in MODELS.items():
            ghi = hourly.get("shortwave_radiation_" + model)
            sun = hourly.get("sunshine_duration_" + model)
            if not ghi or not sun or min(len(ghi), len(sun)) <= index:
                continue
            watts, seconds = ghi[index], sun[index]
            if any(v is None or not math.isfinite(v) or v < 0 for v in (watts, seconds)):
                continue
            grouped[day][label].append((stamp, watts, min(seconds, 3600) / 3600))

    def complete(day):
        midnight = datetime(day.year, day.month, day.day, tzinfo=zone)
        count = round(((midnight + timedelta(days=1)).timestamp() - midnight.timestamp()) / 3600)
        return {k: v for k, v in grouped[day].items() if len(v) == count}

    ratios = []
    for day, energy, stamp in counters:
        models = complete(day)
        if not models or datetime.fromtimestamp(stamp, zone).hour < 22 or not energy:
            continue
        irradiation = mean(sum(w for _, w, _ in rows) for rows in models.values()) / 1000
        if irradiation >= 0.3:
            ratios.append(energy / irradiation)
    factor = median(ratios) if len(ratios) >= 3 else None
    if factor is None and capacity:
        factor = capacity * 0.8
    if not factor:
        raise ValueError("No generation baseline")

    def production(watts):
        value = watts * factor / 1000
        return min(capacity, value) if capacity else value

    days = []
    for offset in range(5):
        day = today + timedelta(days=offset)
        models = complete(day)
        if not models:
            continue
        providers = [{
            "name": label, "sun": sum(s for _, _, s in rows),
            "energy": sum(production(w) for _, w, _ in rows),
            "peak": max(w for _, w, _ in rows),
        } for label, rows in models.items()]
        hours = [{"stamp": rows[0][0], "watts": mean(w for _, w, _ in rows),
                  "sun": mean(s for _, _, s in rows),
                  "energy": mean(production(w) for _, w, _ in rows)}
                 for rows in zip(*models.values())]
        days.append({"date": day.isoformat(), "providers": providers, "hours": hours,
                     "energy": sum(h["energy"] for h in hours),
                     "sun": sum(h["sun"] for h in hours),
                     "peak": max(h["watts"] for h in hours)})
    if not days:
        raise ValueError("No complete forecasts")
    return {"days": days, "calibration_days": len(ratios) if len(ratios) >= 3 else 0,
            "capacity": capacity, "factor": factor}


def forecast(db, station, zone_name):
    zone = ZoneInfo(zone_name)
    now = int(time.time())
    today = datetime.fromtimestamp(now, zone).date()
    with _lock:
        cached = _cache.get(station)
        if cached and cached["today"] == today.isoformat() and now < cached["retry"]:
            return cached
        row = db.execute("""SELECT payload FROM archive WHERE endpoint='station/detail'
                            AND scope=? ORDER BY fetched_at DESC LIMIT 1""", [str(station)]).fetchone()
        if not row:
            raise ValueError("No station detail")
        payload = json.loads(row[0])
        info = next((p for p in (payload, payload.get("station"), payload.get("data"))
                     if isinstance(p, dict) and p.get("locationLat") is not None
                     and p.get("locationLng") is not None), None)
        if not info:
            raise ValueError("No station location")
        capacity = float(info.get("installedCapacity") or 0) or None
        counters = db.execute("""
            SELECT day, sum(production), min(stamp) FROM daily_counters
            WHERE station=? AND day>=? AND day<? GROUP BY day
        """, [station, today - timedelta(days=14), today]).fetchall()
        try:
            hourly = fetch(float(info["locationLat"]), float(info["locationLng"]))
            data = estimate(hourly, zone, today, capacity, counters)
        except (OSError, ValueError, KeyError, TypeError):
            if not cached or cached["today"] != today.isoformat() or now - cached["updated"] > 21600:
                raise
            cached.update(stale=True, retry=now + 300)
            return cached
        data.update(today=today.isoformat(), updated=now, retry=now + 1800, stale=False)
        _cache[station] = data
        return data
