export function format(seconds, zone, options, locale) {
  return new Intl.DateTimeFormat(locale, {timeZone: zone, ...options}).format(seconds * 1000);
}

export function dateKey(seconds, zone) {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(seconds * 1000);
  const part = (type) => parts.find((item) => item.type === type).value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function shiftDay(day, offset) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

export function shiftMonth(month, offset) {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
}

const cookieName = "deye_panels";

function cookie(name) {
  const part = document.cookie.split(/;\s*/).find(item => item.startsWith(name + "="));
  try { return part ? decodeURIComponent(part.slice(name.length + 1)) : null; }
  catch { return null; }
}

function stored() {
  try {
    const data = JSON.parse(cookie(cookieName));
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch { /* Start fresh on a malformed cookie. */ }
  return {};
}

export function readPanels() {
  return Object.fromEntries(Object.entries(stored()).filter(([, value]) => typeof value === "boolean"));
}

function settings() {
  return stored().settings ?? {};
}

export function preference(key) {
  const value = settings()[key];
  return typeof value === "string" ? value : "";
}

function write(panels, preferences) {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  const data = encodeURIComponent(JSON.stringify({ ...panels, settings: preferences }));
  document.cookie = `${cookieName}=${data}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
}

export function savePanels(panels) {
  write(panels, settings());
}

export function savePreference(key, value) {
  write(readPanels(), { ...settings(), [key]: value });
}

export function migratePreferences() {
  if (settings().version === 1) return;
  const legacy = { rate: "deye_ron_kwh", locale: "deye-locale", theme: "deye-theme", template: "deye-flow-template" };
  const migrated = { source: readSource(), range: readRange() };
  try {
    for (const [key, name] of Object.entries(legacy)) {
      const value = localStorage.getItem(name);
      if (value != null) migrated[key] = value.slice(0, 40);
    }
  } catch { /* Storage may be disabled. */ }
  write(readPanels(), { ...migrated, ...settings(), version: 1 });
  if (settings().version !== 1) return;
  for (const name of ["deye_source", "deye_range"]) {
    if (cookie(name) != null) document.cookie = name + "=; Path=/; Max-Age=0; SameSite=Lax";
  }
  try {
    for (const name of Object.values(legacy)) localStorage.removeItem(name);
  } catch { /* The preference cookie is authoritative. */ }
}

export function readSource() {
  const value = settings().source ?? cookie("deye_source");
  return value === "cloud" || value === "dongle" ? value : null;
}

export function sourceForStation(preference, stationId, dongleStations = []) {
  return preference ?? (dongleStations.includes(stationId) ? "dongle" : "cloud");
}

export function saveSource(source) {
  savePreference("source", source);
}

export function readRange() {
  try {
    const value = settings().range ?? JSON.parse(cookie("deye_range"));
    if (value?.monthToDate === true) return { monthToDate: true };
    if (value?.month && /^\d{4}-\d{2}$/.test(value.month) &&
        shiftMonth(value.month, 0) === value.month) return { month: value.month };
    if (value?.day && /^\d{4}-\d{2}-\d{2}$/.test(value.day) &&
        shiftDay(value.day, 0) === value.day) return { day: value.day };
    const localTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
    if (localTime.test(value?.start) && localTime.test(value?.end) &&
        value.end > value.start) return { start: value.start, end: value.end };
  } catch { /* Ignore malformed dates. */ }
  return {};
}

export function saveRange(range) {
  savePreference("range", range);
}

export function dayBounds(day) {
  return { start: `${day}T00:00`, end: `${shiftDay(day, 1)}T00:00` };
}

export function monthBounds(month) {
  return { start: `${month}-01T00:00`, end: `${shiftMonth(month, 1)}-01T00:00` };
}
