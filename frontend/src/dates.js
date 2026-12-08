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

const rangeCookie = "deye_range";
const sourceCookie = "deye_source";
const panelsCookie = "deye_panels";

export function readPanels() {
  const match = document.cookie.split(/;\s*/).find((part) => part.startsWith(panelsCookie + "="));
  try {
    const value = JSON.parse(decodeURIComponent(match?.slice(panelsCookie.length + 1)));
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).filter(([, open]) => typeof open === "boolean"));
    }
  } catch {
    // Ignore missing or malformed cookie values.
  }
  return {};
}

export function savePanels(panels) {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${panelsCookie}=${encodeURIComponent(JSON.stringify(panels))}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
}

export function readSource() {
  const match = document.cookie.split(/;\s*/).find(
    (part) => part.startsWith(sourceCookie + "="),
  );
  try {
    const value = match && decodeURIComponent(match.slice(sourceCookie.length + 1));
    return value === "cloud" || value === "dongle" ? value : null;
  } catch {
    return null;
  }
}

export function sourceForStation(preference, stationId, dongleStations = []) {
  return preference ?? (dongleStations.includes(stationId) ? "dongle" : "cloud");
}

export function saveSource(source) {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${sourceCookie}=${source}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
}

export function readRange() {
  const match = document.cookie.split(/;\s*/).find(
    (part) => part.startsWith(rangeCookie + "="),
  );
  if (match) {
    try {
      const value = JSON.parse(decodeURIComponent(match.slice(rangeCookie.length + 1)));
      if (value?.monthToDate === true) return { monthToDate: true };
      if (value?.month && /^\d{4}-\d{2}$/.test(value.month) &&
          shiftMonth(value.month, 0) === value.month) return { month: value.month };
      if (value?.day && /^\d{4}-\d{2}-\d{2}$/.test(value.day) &&
          shiftDay(value.day, 0) === value.day) return { day: value.day };
      const localTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
      if (localTime.test(value?.start) && localTime.test(value?.end) &&
          value.end > value.start) return { start: value.start, end: value.end };
    } catch {
      // Ignore malformed cookie values.
    }
  }
  return {};
}

export function saveRange(range) {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${rangeCookie}=${encodeURIComponent(JSON.stringify(range))}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
}

export function dayBounds(day) {
  return { start: `${day}T00:00`, end: `${shiftDay(day, 1)}T00:00` };
}

export function monthBounds(month) {
  return { start: `${month}-01T00:00`, end: `${shiftMonth(month, 1)}-01T00:00` };
}
