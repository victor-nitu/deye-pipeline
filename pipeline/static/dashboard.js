"use strict";

const byId = (id) => document.getElementById(id);
const station = byId("station");
const start = byId("start");
const end = byId("end");
const canvas = byId("power");
const tooltip = byId("power-tooltip");
const marker = byId("power-marker");
const powerLines = [
  {index: 1, color: "#007a5c"},
  {index: 2, color: "#b74916"},
];
let axis, hoverPointer;
const message = byId("message");
let series, permissions, refreshTimer, jobTimer;
let selectedDay, requestVersion = 0;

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

function dateKey(seconds, zone) {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(seconds * 1000);
  const part = (type) => parts.find((item) => item.type === type).value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function shiftDay(day, offset) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

function draw() {
  axis = undefined;
  if (!series || canvas.clientWidth === 0) {
    clearHover();
    return;
  }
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
  axis = {left, right, top, bottom, x, y};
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
  for (const line of powerLines) {
    context.strokeStyle = context.fillStyle = line.color;
    context.lineWidth = 2;
    let previous;
    for (const point of points) {
      const [stamp] = point;
      const value = point[line.index];
      if (!Number.isFinite(value)) {
        previous = null;
        continue;
      }
      const sample = {x: x(stamp), y: y(value), stamp};
      const from = previous && stamp - previous.stamp <= Math.max(900, 2 * bucket)
        ? previous : sample;
      if (from !== sample) {
        context.beginPath();
        context.moveTo(from.x, from.y);
        context.lineTo(sample.x, sample.y);
        context.stroke();
      }
      context.fillRect(sample.x - 1, sample.y - 1, 2, 2);
      previous = sample;
    }
  }
  if (hoverPointer) showHover();
}

function hideHover() {
  tooltip.hidden = marker.hidden = true;
}

function clearHover() {
  hoverPointer = undefined;
  hideHover();
}

function nearestAxisReading(y, points, position) {
  let nearest;
  let best = Infinity;
  for (const point of points) {
    for (const value of [point[1], point[2]]) {
      if (!Number.isFinite(value)) continue;
      const distance = Math.abs(y - position(value));
      if (distance < best) {
        best = distance;
        nearest = point;
      }
    }
  }
  return nearest;
}

function nearestTimeReading(x, points, position) {
  let nearest;
  let best = Infinity;
  for (const point of points) {
    if (!Number.isFinite(point[1]) && !Number.isFinite(point[2])) continue;
    const distance = Math.abs(x - position(point[0]));
    if (distance < best) {
      best = distance;
      nearest = point;
    }
  }
  return nearest;
}

function powerLabel(value, signed = false) {
  if (!Number.isFinite(value)) return "—";
  return new Intl.NumberFormat(undefined, {
    maximumFractionDigits: 3, signDisplay: signed ? "exceptZero" : "auto",
  }).format(value) + " kW";
}

function showHover() {
  const bounds = canvas.getBoundingClientRect();
  const x = hoverPointer.clientX - bounds.left;
  const y = hoverPointer.clientY - bounds.top;
  if (!axis || x < 0 || x > axis.right || y < axis.top || y > axis.bottom) {
    hideHover();
    return;
  }
  const reading = x < axis.left
    ? nearestAxisReading(y, series.points, axis.y)
    : nearestTimeReading(x, series.points, axis.x);
  if (!reading) {
    hideHover();
    return;
  }
  const [stamp, production, consumption] = reading;
  byId("power-time").textContent = format(stamp, series.zone, {
    dateStyle: "medium", timeStyle: "medium",
  });
  byId("power-production").textContent = `Production · ${powerLabel(production)}`;
  byId("power-consumption").textContent = `Consumption · ${powerLabel(consumption)}`;
  const delta = Number.isFinite(production) && Number.isFinite(consumption)
    ? Math.round((production - consumption) * 1000) / 1000 : NaN;
  const deltaLabel = byId("power-delta");
  deltaLabel.textContent = `Delta · ${powerLabel(delta, true)}`;
  deltaLabel.className = delta > 0 ? "positive" : delta < 0 ? "negative" : "";
  marker.style.left = `${axis.x(stamp)}px`;
  marker.style.top = `${axis.top}px`;
  marker.style.height = `${axis.bottom - axis.top}px`;
  tooltip.hidden = marker.hidden = false;
  const anchor = Math.max(x, axis.left);
  const tooltipX = anchor + 12 + tooltip.offsetWidth <= bounds.width
    ? anchor + 12 : anchor - tooltip.offsetWidth - 12;
  tooltip.style.left = `${Math.max(0, tooltipX)}px`;
  tooltip.style.top = `${Math.max(0, Math.min(y + 12, bounds.height - tooltip.offsetHeight))}px`;
}

canvas.addEventListener("pointermove", ({clientX, clientY}) => {
  hoverPointer = {clientX, clientY};
  showHover();
});
canvas.addEventListener("pointerleave", clearHover);
canvas.addEventListener("pointercancel", clearHover);

async function load() {
  if (!permissions?.can_read || !station.value) return;
  const selected = station.value;
  const version = ++requestVersion;
  const customRange = !selectedDay && Boolean(start.value && end.value);
  const query = selectedDay
    ? new URLSearchParams({start: selectedDay, end: shiftDay(selectedDay, 1)})
    : customRange ? new URLSearchParams({start: start.value, end: end.value}) : "";
  const result = await api(`/api/stations/${selected}/power?${query}`);
  if (version !== requestVersion || selected !== station.value) return;
  series = result;
  const today = dateKey(Date.now() / 1000, series.zone);
  const displayedDay = dateKey(series.start, series.zone);
  byId("chart-day").textContent = customRange
    ? "Custom interval"
    : format(series.start, series.zone, {dateStyle: "long"});
  byId("next-day").disabled = displayedDay >= today;
  const freshness = series.fetched_at
    ? format(series.fetched_at, series.zone, {dateStyle: "medium", timeStyle: "short"})
    : "Pending first sync";
  byId("freshness").textContent = `${series.zone} · Last fetch: ${freshness}`;
  byId("chart").hidden = false;
  draw();
}

function pageDay(offset) {
  if (!series) return;
  const today = dateKey(Date.now() / 1000, series.zone);
  const target = shiftDay(selectedDay || dateKey(series.start, series.zone), offset);
  if (target > today) return;
  selectDay(target);
  load().catch(showError);
}

function selectDay(day) {
  selectedDay = day;
  start.value = `${day}T00:00`;
  end.value = `${shiftDay(day, 1)}T00:00`;
  message.textContent = "";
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
  const body = range
    ? {start: start.value || series?.start, end: end.value || series?.end}
    : {};
  if (range && (!body.start || !body.end)) {
    message.textContent = "Select an interval to repair.";
    return;
  }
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
  selectedDay = undefined;
  load().catch(showError);
});
station.addEventListener("change", () => {
  clearHover();
  series = undefined;
  if (selectedDay) start.value = end.value = "";
  selectedDay = undefined;
  byId("chart").hidden = true;
  load().catch(showError);
});
byId("previous-day").addEventListener("click", () => pageDay(-1));
byId("next-day").addEventListener("click", () => pageDay(1));
byId("today").addEventListener("click", () => {
  if (series) {
    selectDay(dateKey(Date.now() / 1000, series.zone));
  } else {
    selectedDay = undefined;
    start.value = end.value = message.textContent = "";
  }
  load().catch(showError);
});
byId("refresh").addEventListener("click", () => refetch(false).catch(showError));
byId("repair").addEventListener("click", () => refetch(true).catch(showError));
new ResizeObserver(draw).observe(canvas);
boot().catch((error) => { if (error.status !== 401) showError(error); });
