export function format(seconds, zone, options) {
  return new Intl.DateTimeFormat(undefined, {timeZone: zone, ...options}).format(seconds * 1000);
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


const rangeCookie = "deye_range";

export function readRange() {
  const match = document.cookie.split(/;\s*/).find(
    (part) => part.startsWith(rangeCookie + "="),
  );
  if (match) {
    try {
      const value = JSON.parse(decodeURIComponent(match.slice(rangeCookie.length + 1)));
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
