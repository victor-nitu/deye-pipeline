import assert from "node:assert/strict";
import test from "node:test";
import { appendDongleSample, dongleLiveSeries } from "../src/live-series.js";

const reading = (stamp, watts) => ({
  latest: { stamp, production: watts / 1000, consumption: 1.2, delta: watts / 1000 - 1.2 },
  flow: { stamp, fetched_at: stamp, solar: watts, grid: 300, battery: -100,
    battery_soc: 50, home: 400, ups: 800 },
});

test("one-second dongle samples feed both live chart modes", () => {
  let samples = appendDongleSample([], reading(1000, 500));
  samples = appendDongleSample(samples, reading(1001, 650));
  const cloud = {zone: "Europe/Bucharest", bucket_seconds: 10,
    points: [[900, 0.2, 1.1], [999, 0.4, 1.2], [1000, 0.45, 1.2]],
    raw_points: [[900, 0, 0.3, 0.2, 0.2, 0.7], [999, 0, 0.4, 0.2, 0.4, 0.8]]};
  const series = dongleLiveSeries(cloud, samples, "Europe/Bucharest", 1001, reading(1001, 650));
  assert.deepEqual(series.points, [[900, 0.2, 1.1], [999, 0.4, 1.2],
    [1000, 0.5, 1.2], [1001, 0.65, 1.2]]);
  assert.deepEqual(series.raw_points.at(-1), [1001, -0.1, 0.4, 0.3, 0.65, 0.8]);
  assert.equal(series.bucket_seconds, 10);
  assert.equal(series.local_start, 1000);
  assert.equal(series.is_live_dongle, true);
  assert.deepEqual(cloud.points, [[900, 0.2, 1.1], [999, 0.4, 1.2], [1000, 0.45, 1.2]]);
});

test("live samples replace duplicate seconds and stay within six hours", () => {
  let samples = appendDongleSample([], reading(1000, 500));
  samples = appendDongleSample(samples, reading(1000, 550));
  assert.equal(samples.length, 1);
  assert.equal(samples[0].totals[1], 0.55);
  samples = appendDongleSample(samples, reading(22601, 700));
  assert.deepEqual(samples.map((sample) => sample.stamp), [22601]);
});

test("cloud history remains visible before the first dongle sample", () => {
  const cloud = {zone: "Europe/Bucharest", bucket_seconds: 60,
    points: [[990, 0.2, 1.1]], raw_points: [[990, 0, 0.3, 0.2, 0.2, 0.7]]};
  const series = dongleLiveSeries(cloud, [], "Europe/Bucharest", 1000, null);
  assert.deepEqual(series.points, cloud.points);
  assert.deepEqual(series.raw_points, cloud.raw_points);
  assert.equal(series.local_start, null);
});
