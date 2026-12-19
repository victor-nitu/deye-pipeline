export function historyCsv(series, mode, selection) {
  const [start, end] = selection ?? [series.start, series.end];
  const raw = mode === "raw";
  const points = raw ? series.raw_points : series.points;
  const rows = [raw ? "timestamp_utc,battery_kw,home_kw,grid_kw,solar_kw,ups_kw"
    : "timestamp_utc,production_kw,consumption_kw"];
  for (const [stamp, ...values] of points ?? []) {
    if (stamp >= start && stamp < end) {
      rows.push([new Date(stamp * 1000).toISOString(), ...values].join(","));
    }
  }
  return rows.length > 1 ? rows.join("\r\n") + "\r\n" : null;
}

export function downloadCsv(csv, filename) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
