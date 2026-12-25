# DeyeCloud pipeline

A private DeyeCloud archive and solar power dashboard. The Docker Compose
scheduler queues collection jobs on startup and at the configured intervals.
The pipeline service fetches DeyeCloud data, stores successful responses in
DuckDB, and serves production and consumption in kW. Dashboard and archive
reads use the local database.

The dashboard's **Current source** selector chooses Cloud or a local Deye
DL1000B-WIFI dongle for the Energy flow diagram and History's Live mode.
Dongle readings use read-only Modbus TCP on port 502 and refresh every second.
In Live mode, the chart shows the previous six hours of Cloud history as a
baseline and continues it with one-second dongle samples held only in the
browser session. Both Totals and Raw data modes show that continuation.
Outside Live mode, historical charts, today's statistics, station inventory,
and scheduled collection continue to use DeyeCloud. The selector is saved in
the browser's `deye_panels` preference cookie alongside the tariff, language,
theme, Flow template, selected station, panel visibility and History mode
and range. Existing local preferences migrate on first load. The cookie
lasts one year. Live mode stays session-only. Settings offers Solar Dial,
Circuit, Deye and Homestead. Solar Dial is the default when no template is saved.
See the [template guide](frontend/src/flow-templates/README.md).
 When there is no saved choice, a configured
dongle is selected by default for its station; otherwise Cloud is selected.
If a selected dongle is unreachable, the
current readings show an error without falling back to Cloud.

## Energy estimates

The comparison table shows station power integrated across gaps of at most
15 minutes alongside inverter estimates and the most recent inverter daily
counters for a single local calendar day. Counter timestamps matter because
the last sample can precede midnight. The collector stores daily snapshots
from device/latest and backfills existing archives on upgrade. A counter
difference alone cannot establish inverter overhead. The residual is solar
plus imports and discharge minus home load, charging and exports. It may
include losses, timing differences and sensor error. Estimated battery losses
are shown separately and must not be added to that residual.

Power averages use the duration covered by each metric. Delta uses paired
readings. Coverage excludes future time. For a flat RON/kWh import price,
the browser multiplies avoided kWh by the locally saved rate. The estimate
excludes export payments and fixed fees. History CSV and Parquet downloads
contain the active chart series and its displayed resolution.

The totals card separates direct solar use from later home use of solar energy
stored in the battery. It estimates the latter from archived inverter solar,
battery, grid, and load readings. Charging observed while solar exceeds load is
credited to a solar battery balance after applying
`BATTERY_ROUND_TRIP_EFFICIENCY`; grid charging is tracked separately. On
discharge, the estimate allocates energy between those observed balances and
counts only the solar share sent to the home. The balance carries across day
and chart interval boundaries. Energy already in the battery when collection
began has an unknown source, so this is an estimate, not a billing meter.
Intervals with missing inverter readings longer than 20 minutes are not
integrated. The station totals and inverter flow estimates use different
sampling schedules and may not add up exactly.
Integration splits at changes in power direction, source allocation and
depletion of tracked battery energy. The inverter breakdown and the
**Where energy went** card use those inverter readings for a Sankey
diagram on History. It follows the selected interval. Solar generation enters
once; the battery is a transfer node for charging and later discharge. Energy
stored before the interval appears as a separate source only when discharged.
Unaccounted paths show measurement differences and conversion losses rather
than assigning them to a destination. Hover, focus, or tap a path for its kWh;
the diagram scrolls horizontally on narrow screens.

## Start locally

With Docker Compose running and Python 3 and curl installed, run:

```sh
./scripts/setup.sh
```

The setup wizard prompts for your DeyeCloud region and credentials,
creates the backup token and a dashboard administrator, and starts the
stack. It reuses existing credentials and accounts. Keep your DeyeCloud
developer portal login handy.

### Manual setup

Create `secrets/deye.json` with OpenAPI application credentials and the
DeyeCloud account that can read the plants:

```json
{
  "appId": "your app ID",
  "appSecret": "your app secret",
  "email": "your DeyeCloud email",
  "passwordSha256": "lowercase hexadecimal SHA-256 of your DeyeCloud password"
}
```

You can use `username` in place of `email` or include `companyId` for a
business-member token. A file containing only `{"accessToken":"…"}` works
with a token you manage yourself. Keep the secret file private. The service
refreshes app-issued tokens automatically.

From the repository directory, generate the separate cron credential and
create your first user:

```sh
umask 077
mkdir -p secrets backups
openssl rand -hex 32 > secrets/backup-token
docker compose build
docker compose run --rm --no-deps pipeline python -m pipeline.cli user victor --read --refetch
docker compose up -d
```

Open <http://127.0.0.1:8080>. The graph defaults to today in the selected
station's time zone. Custom date and time inputs also use that time zone.
Run the offline `user` command with the service stopped to create or update
accounts. Supply either or both permission flags to set the account's
permissions. Login sessions survive stack restarts using a signing key
stored on the persistent data volume. Set `SESSION_SECRET` to manage the
key yourself. Changing the key invalidates existing sessions. For remote
deployment, place the service behind HTTPS and set `SECURE_COOKIES=1`. Keep one
service replica as long as it uses the local DuckDB file.

## Deploy with Portainer

Use a **Docker Standalone** environment in Portainer.

1. Copy `stack.env.example` to `stack.env` and fill in the DeyeCloud
   credentials and a random `BACKUP_TOKEN` (`openssl rand -hex 32`).
   Use one of the credential formats in the example. Keep the filled file
   private.
2. Before deploying, create the first dashboard administrator on the target
   Docker host. Use the same project name here and in Portainer so both
   commands use the same data volume:

   ```sh
   docker compose --env-file stack.env -f compose.portainer.yaml -p deye-pipeline \
     run --rm --no-deps pipeline python -m pipeline.cli user --create-only --read --refetch admin
   ```

3. In Portainer, go to **Stacks → Add stack**, name the stack
   `deye-pipeline`, and upload `compose.portainer.yaml`. Under
   **Environment variables**, load the filled `stack.env` file and deploy.
4. The dashboard binds to loopback by default. Access it through a proxy or
   SSH tunnel, or set `PIPELINE_BIND_IP` to the host interface you intend
   to serve. For a dashboard served over HTTPS, set `SECURE_COOKIES=1`.

The stack pulls `nightsh/deye-pipeline:latest` and
`nightsh/deye-scheduler:latest` from Docker Hub. Both images can be
overridden in `stack.env`. DuckDB and backups use separate named volumes.
Keep an off-host copy of backups if you need recovery after host loss.
[Portainer stack documentation](https://docs.portainer.io/user/docker/stacks/add)

For environment-based credentials, `DEYE_ACCESS_TOKEN` takes precedence.
`DEYE_CREDENTIALS_JSON` accepts the same object as `secrets/deye.json`.
Individual `DEYE_*` credential variables override the corresponding JSON
or file settings when nonempty. `BACKUP_TOKEN` takes precedence over the
mounted backup token file.

### Automatic redeploys from GitHub

In the repository's **Settings → Secrets and variables → Actions**, add:

| Kind | Name | Value |
| --- | --- | --- |
| Secret | `DOCKERHUB_TOKEN` | Docker Hub access token with write access to both image repositories |
| Variable | `DOCKERHUB_USERNAME` | Docker Hub username, optional when using `nightsh` |
| Variable | `PORTAINER_WEBHOOK_URL` | Full stack webhook URL copied from Portainer, reachable by GitHub-hosted runners |

On pushes to `main`, [the workflow](.github/workflows/publish-and-deploy.yml)
publishes AMD64 and ARM64 images with `latest` and commit SHA tags. After
both pushes succeed, it sends a POST to the webhook. Keep the stack image
variables on the `latest` tags for automatic redeploys. The stack webhook
requires Portainer Business Edition on a non-Edge environment.
[Portainer stack webhooks](https://docs.portainer.io/user/docker/stacks/webhooks)

## Settings

Set these in a local `.env` and recreate the service after changes.

| Variable | Default | Purpose |
| --- | --- | --- |
| `DEYE_REGION` | `eu` | Deye data center, one of `eu`, `am`, or `india` |
| `DEYE_BUSINESS_INVENTORY` | `0` | Set to `1` with a business token and `HISTORY_START` to also archive devices unattached to a station |
| `HISTORY_START` | Station start date | Override with the earliest date to request, such as `2026-12-01`. Required when DeyeCloud omits the station start. |
| `STATION_TIMEZONE` | `Europe/Bucharest` | Fallback if upstream does not supply a valid IANA zone |
| `LIVE_SYNC_SECONDS` | `900` | Power, device telemetry, snapshots, and alarms |
| `DAILY_SYNC_SECONDS` | `86400` | Station/device discovery, measurement catalogs, and completed daily history |
| `SYNC_OVERLAP_SECONDS` | `600` | Recent overlap on timestamp-based incremental reads |
| `HISTORY_WINDOW_SECONDS` | `3600` | Request window for timestamp-based history |
| `DEYE_REQUESTS_PER_MINUTE` | `30` | Shared per-process budget for all DeyeCloud requests |
| `DEYE_WATTS_PER_POWER_UNIT` | `1` | Station power conversion factor before dividing watts by 1,000 |
| `BATTERY_ROUND_TRIP_EFFICIENCY` | `0.9` | Estimated share of solar charging energy available for later use (greater than 0, at most 1) |
| `DEYE_DONGLE_HOST` | `192.168.68.68` | Local dongle host for a single station; the pipeline container must be able to reach it on TCP 502 |
| `DEYE_DONGLE_STATION_ID` | unset | Required with `DEYE_DONGLE_HOST` when Cloud has multiple stations |
| `DEYE_DONGLES_JSON` | unset | JSON map of station IDs to dongle hosts for multiple mapped dongles; overrides the single host |
| `PIPELINE_PORT` | `8080` | Published port, bound to localhost |
| `HOST_BACKUP_DIRECTORY` | `./backups` | Private host directory for database snapshots |

The scheduler uses the existing automation token in `secrets/backup-token`
to submit jobs over the Compose network. Check its schedule with
`docker compose logs scheduler` and collection failures with
`docker compose logs pipeline`.

The collector discovers accessible stations and their associated devices.
It archives the documented inventory, latest readings, timestamped history,
alarms, measurement-point catalogs, and daily history for supported sources.
Available history and fields depend on the DeyeCloud account and device.
Check `docker compose logs pipeline` for upstream failures or unsupported
streams. Failed windows are retried from the last successful checkpoint.
A checkpoint marks a completed request interval. An empty successful
response cannot establish whether the upstream source retained readings
for that interval, so the graph plots gaps where samples are missing.

## Private API

Authenticate with `POST /api/login` using a JSON object with `user` and
`password`, and retain the session cookie. Read endpoints are:

- `GET /api/stations`
- `GET /api/stations/{id}/power`, optionally with `start` and `end`
- `GET /api/stations/{id}/current?source=cloud|dongle` for current flow and
  production/consumption readings; Dongle requires a configured station mapping
- `GET /api/archive`, optionally with `endpoint`, `scope`, and `after`
  (the last returned digest for pagination)

The power API accepts ISO timestamps or Unix seconds, with an exclusive
end. It averages power when a long range needs downsampling. Use
`POST /api/stations/{id}/refetch` with `{}` for a recent refresh or
`{"start":"…","end":"…"}` for a repair. Poll `GET /api/jobs/{id}` for
progress. Duplicate in-flight requests share a job and each accepted
request counts against that user's rolling two-per-minute limit.

## Back up and recover

From a separate host cron, run the following command daily from the
repository directory. It submits a job and returns its ID immediately.

```sh
docker compose exec -T pipeline python -m pipeline.cli backup
```

Check completion using:

```sh
docker compose exec -T pipeline python -m pipeline.cli backup-status JOB_ID
```

The service writes a verified DuckDB snapshot and SHA-256 manifest to the
backup directory. Each successful backup has its own filename. Keep the
two files together and place the backup directory on storage independent
of the DuckDB volume if you need recovery after host loss.

After corruption, stop the service and restore the chosen backup. Use its
actual filename in place of `deye-TIMESTAMP.duckdb`.

```sh
docker compose stop pipeline
docker compose run --rm --no-deps pipeline python -m pipeline.cli restore /backups/deye-TIMESTAMP.duckdb
docker compose up -d
```

Restore validates the backup before moving the old database and its WAL,
if present, to a timestamped quarantine directory on the data volume.
The collector resumes from each restored stream's checkpoint at startup.

## Tests

The dashboard uses React, Vite, Tailwind CSS, and shadcn/ui. Compose builds
the frontend and Flask serves the compiled assets. To work on the frontend
with hot reload against a running local Compose stack, run `npm ci` and
`npm run dev` from `frontend/`. To build without Docker, run `npm run build`
from the same directory.

```sh
python -m pip install -r requirements.txt
python -m unittest discover -s tests -v
```

[DeyeCloud endpoint reference](https://developer.deyecloud.com/openmcp/docs/deye-open-mcp-tools.html)

## Weather

The service refreshes five-day forecasts for each station every 30 minutes. The
server sends coordinates rounded to 0.01 degrees to [Open-Meteo](https://open-meteo.com/en/docs)
and caches forecasts for 30 minutes. It can reuse a same-day forecast for up
to six hours during outages. No Deye credentials or readings are sent.
The page combines complete DWD ICON, NOAA GFS and ECMWF IFS hourly forecasts
in station time. The daily range is the spread of model outputs.

For each of the last 14 completed local days, divide production from a late
inverter counter by the day's modeled horizontal irradiation. Use the median
ratio from at least three eligible days to convert hourly irradiance into
energy, capped at installed capacity per hour. This approximates the effects
of panel orientation and system losses. With less data, assume an 80%
performance ratio. Today's estimate includes elapsed hours.

Each successful refresh writes a timestamped snapshot to DuckDB, including
the individual daily predictions, weights and combined hourly estimates.
Scoring uses the last complete three-model forecast issued the previous
local day. Only completed days with inverter counters from 22:00 or later
qualify. Zero production counts. Missing readings do not count as zero.

For the last 30 calendar days, rank providers by mean absolute error in kWh
on those same matched days. Normalize inverse errors with a 0.1 kWh floor.
With n matched days, the blend uses n/(n+7) of those normalized weights
and 7/(n+7) of equal weights. The day-ahead weights apply to all horizons,
renormalized for available models. The combined forecast is evaluated as
originally issued. No past forecasts are reconstructed from observed weather.
