export const DONGLE_LIVE_WINDOW_SECONDS = 6 * 60 * 60;

const kilowatts = (watts) => Number.isFinite(watts) ? watts / 1000 : null;

export function appendDongleSample(samples, reading) {
  const stamp = reading?.latest?.stamp;
  if (!Number.isFinite(stamp) || !reading.flow) return samples;
  const flow = reading.flow;
  const point = {
    stamp,
    totals: [stamp, reading.latest.production, reading.latest.consumption],
    raw: [stamp, kilowatts(flow.battery), kilowatts(flow.home),
      kilowatts(flow.grid), kilowatts(flow.solar), kilowatts(flow.ups)],
  };
  return [...samples.filter((sample) => sample.stamp >= stamp - DONGLE_LIVE_WINDOW_SECONDS
    && sample.stamp < stamp), point];
}

export function dongleLiveSeries(cloudSeries, samples, zone, now, reading) {
  if (!cloudSeries && !samples.length) return null;
  const start = now - DONGLE_LIVE_WINDOW_SECONDS;
  const localStart = samples[0]?.stamp ?? null;
  const baseline = (points) => (points ?? []).filter(([stamp]) =>
    stamp >= start && stamp <= now && (localStart === null || stamp < localStart));
  return {
    zone: cloudSeries?.zone ?? zone,
    start,
    end: now + 1,
    bucket_seconds: cloudSeries?.bucket_seconds ?? 1,
    points: [...baseline(cloudSeries?.points), ...samples.map((sample) => sample.totals)],
    raw_points: [...baseline(cloudSeries?.raw_points), ...samples.map((sample) => sample.raw)],
    latest: reading?.latest ?? null,
    latest_fetched_at: reading?.flow?.fetched_at ?? null,
    flow: reading?.flow ?? null,
    is_live_dongle: true,
    local_start: localStart,
  };
}
