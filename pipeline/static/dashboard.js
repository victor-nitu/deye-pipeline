"use strict";

const byId = (id) => document.getElementById(id);
const station = byId("station");
const start = byId("start");
const end = byId("end");
const canvas = byId("power");
const message = byId("message");
let series, permissions, refreshTimer, jobTimer;

async function api(path, body) {
  const options = body === undefined ? {} : {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify(body),
  };
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error);
    error.status = response.status;
    throw error;
  }
  return data;
}

function format(seconds, zone, options) {
  return new Intl.DateTimeFormat(undefined, {timeZone: zone, ...options}).format(seconds * 1000);
}

function draw() {
  if (!series || canvas.clientWidth === 0) return;
  const {points, start: first, end: last, zone, bucket_seconds: bucket} = series;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const scale = window.devicePixelRatio || 1;
  canvas.width = width * scale;
  canvas.height = height * scale;
  const context = canvas.getContext("2d");
  context.scale(scale, scale);
  context.font = "12px system-ui";
  const values = points.flatMap(([, production, consumption]) => [production, consumption])
    .filter(Number.isFinite);
  const min = Math.min(0, ...values);
  const max = Math.max(min + 0.1, ...values);
  const left = 55, right = width - 18, top = 27, bottom = height - 33;
  const x = (stamp) => left + (stamp - first) / (last - first) * (right - left);
  const y = (value) => bottom - (value - min) / (max - min) * (bottom - top);
  context.fillStyle = "#35544a";
  context.fillText("kW", 6, 15);
  for (let tick = 0; tick <= 4; tick++) {
    const value = min + tick * (max - min) / 4;
    context.strokeStyle = "#e0e8e3";
    context.beginPath();
    context.moveTo(left, y(value));
    context.lineTo(right, y(value));
    context.stroke();
    context.fillText(value.toFixed(max - min < 1 ? 2 : 1), 5, y(value) + 4);
  }
  const ticks = width < 525 ? 2 : 4;
  for (let tick = 0; tick <= ticks; tick++) {
    const stamp = first + tick * (last - first) / ticks;
    const options = last - first > 93600
      ? {month: "short", day: "numeric"} : {hour: "2-digit", minute: "2-digit"};
    const label = format(stamp, zone, options);
    context.fillText(label, Math.min(right - context.measureText(label).width,
                                     Math.max(left, x(stamp) - 25)), height - 9);
  }
  if (!values.length) {
    context.fillText("No readings for this interval", left + 10, top + 24);
  }
  for (const [index, color] of [[1, "#007a5c"], [2, "#b74916"]]) {
    context.strokeStyle = context.fillStyle = color;
    context.lineWidth = 2;
    let previous;
    for (const point of points) {
      const [stamp] = point;
      const value = point[index];
      if (!Number.isFinite(value)) {
        previous = null;
        continue;
      }
      context.beginPath();
      if (previous && stamp - previous[0] <= Math.max(900, 2 * bucket)) {
        context.moveTo(x(previous[0]), y(previous[index]));
        context.lineTo(x(stamp), y(value));
        context.stroke();
      }
      context.fillRect(x(stamp) - 1, y(value) - 1, 2, 2);
      previous = point;
    }
  }
}

async function load() {
  if (!permissions?.can_read || !station.value) return;
  const selected = station.value;
  const query = start.value && end.value ? new URLSearchParams({start: start.value, end: end.value}) : "";
  const result = await api(`/api/stations/${selected}/power?${query}`);
  if (selected !== station.value) return;
  series = result;
  const freshness = series.fetched_at
    ? format(series.fetched_at, series.zone, {dateStyle: "medium", timeStyle: "short"})
    : "Pending first sync";
  byId("freshness").textContent = `${series.zone} · Last fetch: ${freshness}`;
  byId("chart").hidden = false;
  draw();
}

async function boot() {
  permissions = await api("/api/stations");
  byId("login").hidden = true;
  byId("logout").hidden = false;
  byId("dashboard").hidden = false;
  byId("admin").hidden = !permissions.can_refetch;
  byId("apply").hidden = byId("today").hidden = !permissions.can_read;
  station.replaceChildren(...permissions.stations.map(({id, name}) => new Option(name, id)));
  if (!station.value) message.textContent = "No stations available yet. Check initial sync and permissions.";
  await load();
  refreshTimer = setInterval(() => load().catch(showError), 60000);
}

function showError(error) {
  message.textContent = error.message;
}

async function refetch(range) {
  if (!station.value) return;
  const body = range ? {start: start.value, end: end.value} : {};
  const {id} = await api(`/api/stations/${station.value}/refetch`, body);
  clearTimeout(jobTimer);
  const poll = async () => {
    const job = await api(`/api/jobs/${id}`);
    byId("job").textContent = `Refetch: ${job.state}${job.detail ? " · " + job.detail : ""}`;
    if (job.state === "queued" || job.state === "running") {
      jobTimer = setTimeout(() => poll().catch(showError), 1500);
    } else {
      await load();
    }
  };
  await poll();
}

byId("login").addEventListener("submit", async (event) => {
  event.preventDefault();
  message.textContent = "";
  try {
    await api("/api/login", Object.fromEntries(new FormData(event.target)));
    event.target.reset();
    await boot();
  } catch (error) {
    message.textContent = error.status === 401 ? "Check your username and password." : error.message;
  }
});
byId("logout").addEventListener("click", async () => {
  try {
    await api("/api/logout", {});
    clearInterval(refreshTimer);
    clearTimeout(jobTimer);
    location.reload();
  } catch (error) { showError(error); }
});
byId("interval").addEventListener("submit", (event) => {
  event.preventDefault();
  if (Boolean(start.value) !== Boolean(end.value)) {
    message.textContent = "Enter both ends of the interval.";
    return;
  }
  message.textContent = "";
  load().catch(showError);
});
station.addEventListener("change", () => load().catch(showError));
byId("today").addEventListener("click", () => {
  start.value = end.value = message.textContent = "";
  load().catch(showError);
});
byId("refresh").addEventListener("click", () => refetch(false).catch(showError));
byId("repair").addEventListener("click", () => refetch(true).catch(showError));
new ResizeObserver(draw).observe(canvas);
boot().catch((error) => { if (error.status !== 401) showError(error); });
