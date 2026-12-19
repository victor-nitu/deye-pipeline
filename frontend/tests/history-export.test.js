import assert from "node:assert/strict";
import test from "node:test";
import { historyCsv, historyParquet } from "../src/history-export.js";

test("CSV respects selection bounds and keeps zero and missing values distinct", () => {
  const series = { start: 1, end: 4, points: [[1,1,1], [2,0,null], [3,2,2]],
    raw_points: [[2,-1,2,3,4,5]] };
  assert.equal(historyCsv(series, "totals", [2,3]),
    "timestamp_utc,production_kw,consumption_kw\r\n1970-01-01T00:00:02.000Z,0,\r\n");
  assert.match(historyCsv(series, "raw"), /Z,-1,2,3,4,5\r\n$/);
  assert.equal(historyCsv(series, "raw", [1,2]), null);
});

test("Parquet preserves the CSV selection, timestamps, nulls and signed power", async () => {
  const { parquetReadObjects } = await import("hyparquet");
  const series = { start: 1, end: 4, points: [[1,1,1], [2,0,null], [3,2,2]],
    raw_points: [[2,-1,2,3,4,5]] };
  for (const mode of ["totals", "raw"]) {
    const file = await historyParquet(series, mode, [2,3]);
    const [row, ...rest] = await parquetReadObjects({ file });
    assert.equal(rest.length, 0);
    const [date, ...values] = Object.values(row);
    assert.equal(historyCsv(series, mode, [2,3]),
      Object.keys(row).join(",") + "\r\n" + [date.toISOString(), ...values].join(",") + "\r\n");
    if (mode === "totals") assert.equal(row.consumption_kw, null);
  }
});
