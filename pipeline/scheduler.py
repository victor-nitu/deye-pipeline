"""Submit scheduled collection jobs to the pipeline's internal API."""

import json
import logging
import os
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from .config import automation_token

LOG = logging.getLogger(__name__)


def interval(name, default):
    seconds = int(os.getenv(name, str(default)))
    if seconds <= 0:
        raise ValueError(f"{name} must be positive")
    return seconds


class Scheduler:
    def __init__(self):
        self.periods = {
            "inventory": interval("DAILY_SYNC_SECONDS", 86400),
            "telemetry": interval("LIVE_SYNC_SECONDS", 5),
        }
        self.due = dict.fromkeys(self.periods, 0)
        self.pending = {}
        self.base = os.getenv("PIPELINE_INTERNAL_URL", "http://pipeline:8080").rstrip(
            "/"
        )

    def request(self, route, method):
        token = automation_token()
        if not token:
            raise OSError("Configure BACKUP_TOKEN or mount the backup token file")
        request = Request(
            self.base + route,
            method=method,
            headers={"Authorization": f"Bearer {token}"},
        )
        with urlopen(request, timeout=5) as response:
            return json.load(response)

    def tick(self, now):
        for kind, seconds in self.periods.items():
            try:
                job = self.pending.get(kind)
                if job:
                    try:
                        state = self.request(f"/api/jobs/{job}", "GET")["state"]
                    except HTTPError as error:
                        if error.code != 404:
                            raise
                        state = "missing"
                    if state in ("queued", "running"):
                        continue
                    del self.pending[kind]
                    if state == "missing":
                        self.due[kind] = now
                    if state == "failed":
                        LOG.warning("%s sync failed; will retry", kind)
                        self.due[kind] = min(
                            self.due[kind], now + min(self.periods.values())
                        )
                if now >= self.due[kind]:
                    job = self.request(f"/internal/sync/{kind}", "POST")["id"]
                    self.pending[kind] = job
                    self.due[kind] = (now // seconds + 1) * seconds
                    LOG.info("Submitted %s sync %s", kind, job)
            except OSError as error:
                LOG.warning(
                    "Pipeline request for %s could not complete: %s", kind, error
                )


if __name__ == "__main__":
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s"
    )
    scheduler = Scheduler()
    while True:
        scheduler.tick(time.time())
        time.sleep(5)
