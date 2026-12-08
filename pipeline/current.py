"""Read-only adapters for current Cloud and local dongle measurements."""

import json
import os
import socket
import struct
import threading
import time


class CurrentSourceError(RuntimeError):
    pass


class DongleConfig:
    def __init__(self, host="", station_id=None, mappings=None):
        self.host = host.strip()
        self.station_id = station_id
        self.mappings = mappings or {}

    @classmethod
    def from_env(cls):
        host = os.getenv("DEYE_DONGLE_HOST", "")
        station = os.getenv("DEYE_DONGLE_STATION_ID", "").strip()
        raw = os.getenv("DEYE_DONGLES_JSON", "").strip()
        try:
            mappings = json.loads(raw) if raw else {}
            if not isinstance(mappings, dict) or not all(
                str(key).isdigit() and isinstance(value, str) and value.strip()
                for key, value in mappings.items()
            ):
                raise ValueError
            station_id = int(station) if station else None
        except ValueError:
            raise ValueError("Invalid DEYE_DONGLE_STATION_ID or DEYE_DONGLES_JSON") from None
        return cls(host, station_id, {int(key): value.strip() for key, value in mappings.items()})

    def host_for(self, station, station_ids):
        if self.mappings:
            return self.mappings.get(station)
        if not self.host:
            return None
        if self.station_id is not None:
            return self.host if station == self.station_id else None
        return self.host if len(station_ids) == 1 and station_ids[0] == station else None

    def available(self, station_ids):
        return [station for station in station_ids if self.host_for(station, station_ids)]


class CloudCurrent:
    def __init__(self, flow_reader):
        self.flow_reader = flow_reader

    def read(self, db, station, zone):
        row = db.execute("""
            SELECT stamp, production, consumption, production - consumption
            FROM power WHERE station=? AND (production IS NOT NULL OR consumption IS NOT NULL)
            ORDER BY stamp DESC LIMIT 1
        """, [station]).fetchone()
        return {"source": "cloud", "flow": self.flow_reader(db, station, zone),
                "latest": dict(zip(("stamp", "production", "consumption", "delta"), row))
                if row else None}


def _read_exact(sock, size):
    data = b""
    while len(data) < size:
        chunk = sock.recv(size - len(data))
        if not chunk:
            raise CurrentSourceError("Dongle closed the Modbus connection")
        data += chunk
    return data


def _holding_registers(sock, address, count, transaction):
    # Modbus TCP, unit 1, function 03 (read holding registers); never writes.
    request = struct.pack(">HHHBBHH", transaction, 0, 6, 1, 3, address, count)
    sock.sendall(request)
    header = _read_exact(sock, 7)
    received_transaction, protocol, length, unit = struct.unpack(">HHHB", header)
    if received_transaction != transaction or protocol != 0 or unit != 1 or length < 3:
        raise CurrentSourceError("Dongle returned an invalid Modbus header")
    body = _read_exact(sock, length - 1)
    if body[0] != 3 or body[1] != count * 2 or len(body) != 2 + count * 2:
        raise CurrentSourceError("Dongle rejected the Modbus read")
    return struct.unpack(">" + "H" * count, body[2:])


def _signed(value):
    return value if value < 0x8000 else value - 0x10000


class DongleCurrent:
    def __init__(self, config):
        self.config = config
        self.lock = threading.Lock()
        self.cache = {}

    def read(self, db, station, zone):
        station_ids = [row[0] for row in db.execute("SELECT id FROM stations ORDER BY id").fetchall()]
        host = self.config.host_for(station, station_ids)
        if not host:
            raise CurrentSourceError("No dongle is configured for this station")
        with self.lock:
            cached = self.cache.get(host)
            if cached and time.monotonic() - cached[0] < 0.8:
                return cached[1]
            try:
                with socket.create_connection((host, 502), timeout=2) as sock:
                    sock.settimeout(2)
                    device_type = _holding_registers(sock, 0, 1, 1)[0]
                    if device_type not in (5, 0x0500):
                        raise CurrentSourceError(f"Unsupported inverter Modbus type: {device_type}")
                    battery_soc, _, battery_raw = _holding_registers(sock, 588, 3, 2)
                    grid = _signed(_holding_registers(sock, 625, 1, 3)[0])
                    ups = _holding_registers(sock, 643, 1, 4)[0]
                    load = _signed(_holding_registers(sock, 653, 1, 5)[0])
                    solar = sum(_holding_registers(sock, 672, 4, 6))
            except (OSError, TimeoutError) as error:
                raise CurrentSourceError(f"Cannot read dongle at {host}: {error}") from None
            now = int(time.time())
            flow = {"solar": solar, "grid": grid, "battery": _signed(battery_raw),
                    "battery_soc": battery_soc if battery_soc <= 100 else None,
                    "ups": ups, "home": max(0, load - ups),
                    "stamp": now, "fetched_at": now}
            result = {"source": "dongle", "flow": flow,
                      "latest": {"stamp": now, "production": solar / 1000,
                                 "consumption": load / 1000,
                                 "delta": (solar - load) / 1000}}
            self.cache[host] = (time.monotonic(), result)
            return result


class CurrentSources:
    def __init__(self, flow_reader, config=None):
        config = config or DongleConfig.from_env()
        self.config = config
        self.sources = {"cloud": CloudCurrent(flow_reader), "dongle": DongleCurrent(config)}

    def read(self, source, db, station, zone):
        if source not in self.sources:
            raise ValueError("Choose cloud or dongle as the current data source")
        return self.sources[source].read(db, station, zone)
