import assert from "node:assert/strict";
import test from "node:test";
import { historyCsv } from "../src/history-export.js";

test("CSV respects selection bounds and keeps zero and missing values distinct", () => {
  const series = { start: 1, end: 4, points: [[1,1,1], [2,0,null], [3,2,2]],
    raw_points: [[2,-1,2,3,4,5]] };
  assert.equal(historyCsv(series, "totals", [2,3]),
    "timestamp_utc,production_kw,consumption_kw\r\n1970-01-01T00:00:02.000Z,0,\r\n");
  assert.match(historyCsv(series, "raw"), /Z,-1,2,3,4,5\r\n$/);
  assert.equal(historyCsv(series, "raw", [1,2]), null);
});
