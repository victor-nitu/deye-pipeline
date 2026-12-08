"""Current-source mapping and read-only Modbus protocol checks."""

import struct
import unittest
from unittest.mock import patch

import duckdb
from werkzeug.security import generate_password_hash

from pipeline.current import DongleConfig, DongleCurrent
from pipeline.store import SCHEMA
from pipeline.web import create_app


class ModbusSocket:
    values = {0: 5, 588: 50, 589: 0, 590: 0xFFFE, 625: 984,
              643: 870, 653: 892, 672: 10, 673: 20, 674: 0, 675: 0}

    def __init__(self):
        self.pending = b""
        self.requests = []

    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass

    def settimeout(self, _):
        pass

    def sendall(self, request):
        transaction, protocol, length, unit, function, address, count = struct.unpack(
            ">HHHBBHH", request
        )
        assert (protocol, length, unit, function) == (0, 6, 1, 3)
        self.requests.append((address, count))
        data = struct.pack(">" + "H" * count,
                           *(self.values[address + offset] for offset in range(count)))
        self.pending = struct.pack(">HHHBBB", transaction, 0, 3 + len(data), 1, 3,
                                   len(data)) + data

    def recv(self, count):
        # Deliberately split frames to exercise the exact-length reader.
        chunk, self.pending = self.pending[:min(count, 3)], self.pending[min(count, 3):]
        return chunk


class CurrentTests(unittest.TestCase):
    def setUp(self):
        self.db = duckdb.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.execute(SCHEMA)
        self.db.execute("INSERT INTO stations VALUES (7, 'Roof', 'Europe/Bucharest', 0)")

    def test_station_mapping_requires_explicit_choice_with_multiple_stations(self):
        config = DongleConfig("192.168.68.68")
        self.assertEqual(config.available([7]), [7])
        self.assertEqual(config.available([7, 8]), [])
        self.assertEqual(DongleConfig("192.168.68.68", 8).available([7, 8]), [8])
        self.assertEqual(DongleConfig(mappings={7: "192.168.68.68", 8: "192.168.68.69"})
                         .available([7, 8]), [7, 8])

    def test_dongle_maps_read_only_registers_to_dashboard_units(self):
        sock = ModbusSocket()
        adapter = DongleCurrent(DongleConfig("192.168.68.68"))
        with patch("pipeline.current.socket.create_connection", return_value=sock):
            result = adapter.read(self.db, 7, "Europe/Bucharest")
        self.assertEqual(sock.requests, [(0, 1), (588, 3), (625, 1), (643, 1),
                                         (653, 1), (672, 4)])
        self.assertEqual({key: result["flow"][key] for key in
                          ("solar", "grid", "battery", "battery_soc", "ups", "home")},
                         {"solar": 30, "grid": 984, "battery": -2, "battery_soc": 50,
                          "ups": 870, "home": 22})
        self.assertEqual(result["latest"]["production"], 0.03)
        self.assertEqual(result["latest"]["consumption"], 0.892)

    def test_current_api_requires_read_access_and_never_falls_back(self):
        self.db.execute("INSERT INTO users VALUES (?, ?, true, false)",
                        ["reader", generate_password_hash("password")])
        self.db.execute("INSERT INTO power VALUES (7, 100, 1.5, 2.0)")
        service = type("ServiceStub", (), {"db": self.db})()
        with patch.dict("os.environ", {"SESSION_SECRET": "test-secret",
                                    "DEYE_DONGLE_HOST": "192.168.68.68"}):
            client = create_app(service, start=False).test_client()
        self.assertEqual(client.get("/api/stations/7/current?source=dongle").status_code, 401)
        client.post("/api/login", json={"user": "reader", "password": "password"})
        self.assertEqual(client.get("/api/stations").json["dongle_stations"], [7])
        self.assertEqual(client.get("/api/stations/7/current?source=cloud").json["latest"]
                         ["production"], 1.5)
        with patch("pipeline.current.socket.create_connection", side_effect=OSError("offline")):
            response = client.get("/api/stations/7/current?source=dongle")
        self.assertEqual(response.status_code, 503)
        self.assertIn("offline", response.json["error"])
        with patch("pipeline.current.socket.create_connection", return_value=ModbusSocket()):
            response = client.get("/api/stations/7/current?source=dongle")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["source"], "dongle")
        self.assertEqual(response.json["flow"]["home"], 22)


if __name__ == "__main__":
    unittest.main()
