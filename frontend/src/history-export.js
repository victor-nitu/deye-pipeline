function historyTable(series, mode, selection) {
  const [start, end] = selection ?? [series.start, series.end];
  const raw = mode === "raw";
  const points = raw ? series.raw_points : series.points;
  const columns = raw ? ["timestamp_utc", "battery_kw", "home_kw", "grid_kw", "solar_kw", "ups_kw"]
    : ["timestamp_utc", "production_kw", "consumption_kw"];
  return { columns, rows: (points ?? []).filter(([stamp]) => stamp >= start && stamp < end) };
}

export function historyCsv(series, mode, selection) {
  const { columns, rows } = historyTable(series, mode, selection);
  if (!rows.length) return null;
  return [columns.join(","), ...rows.map(([stamp, ...values]) =>
    [new Date(stamp * 1000).toISOString(), ...values].join(","))].join("\r\n") + "\r\n";
}

export async function historyParquet(series, mode, selection) {
  const { columns, rows } = historyTable(series, mode, selection);
  if (!rows.length) return null;
  const { parquetWriteBuffer } = await import("hyparquet-writer");
  return parquetWriteBuffer({
    columnData: columns.map((name, index) => ({
      name,
      type: index === 0 ? "TIMESTAMP" : "DOUBLE",
      data: rows.map(row => index === 0 ? new Date(row[0] * 1000) : row[index] ?? null),
    })),
  });
}

export function downloadHistory(data, filename) {
  const type = filename.endsWith(".csv") ? "text/csv;charset=utf-8" : "application/vnd.apache.parquet";
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([data], { type }));
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
