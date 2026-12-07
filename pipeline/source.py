"""Read-only DeyeCloud OpenAPI client."""
import hashlib
import json
import os
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen


REGIONS = {"eu": "eu1", "am": "us1", "india": "india"}


class Source:
    def __init__(self):
        self.base = f"https://{REGIONS[os.getenv('DEYE_REGION', 'eu')]}-developer.deyecloud.com"
        self.secret_path = Path(os.getenv("DEYE_SECRET_FILE", "/run/secrets/deye"))
        self.token = None
        self.expires = 0
        self.next_call = 0
        self.spacing = 60 / int(os.getenv("DEYE_REQUESTS_PER_MINUTE", "30"))

    def _post(self, path, body, token=None):
        headers = {"Content-Type": "application/json"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        for attempt in range(4):
            time.sleep(max(0, self.next_call - time.monotonic()))
            self.next_call = time.monotonic() + self.spacing
            request = Request(self.base + "/v1.0/" + path, json.dumps(body).encode(), headers)
            try:
                with urlopen(request, timeout=30) as response:
                    payload = json.load(response)
                break
            except HTTPError as error:
                if error.code == 401:
                    raise
                if attempt == 3 or (error.code != 429 and error.code < 500):
                    raise RuntimeError(f"{path.split('?')[0]} returned HTTP {error.code}") from None
                retry_after = error.headers.get("Retry-After", "")
                time.sleep(max(2 ** attempt, int(retry_after) if retry_after.isdigit() else 0))
            except (TimeoutError, URLError):
                if attempt == 3:
                    raise RuntimeError(f"{path.split('?')[0]} timed out") from None
                time.sleep(2 ** attempt)
        if payload.get("success") is not True:
            raise RuntimeError(f"{path.split('?')[0]}: {payload.get('code')} {payload.get('msg', '')}")
        return payload

    def authenticate(self):
        credentials = json.loads(self.secret_path.read_text())
        if "accessToken" in credentials:
            self.token = credentials["accessToken"]
            self.expires = float("inf")
            return
        path = "account/token?" + urlencode({"appId": credentials.pop("appId")})
        if "password" in credentials:
            credentials["password"] = hashlib.sha256(credentials["password"].encode()).hexdigest()
        else:
            credentials["password"] = credentials.pop("passwordSha256")
        self.token = self._post(path, credentials)["accessToken"]
        self.expires = time.monotonic() + 86400 * 50

    def fetch(self, path, body):
        if time.monotonic() >= self.expires:
            self.authenticate()
        try:
            return self._post(path, body, self.token)
        except HTTPError:
            self.authenticate()
            try:
                return self._post(path, body, self.token)
            except HTTPError:
                raise RuntimeError(f"{path} returned HTTP 401") from None
