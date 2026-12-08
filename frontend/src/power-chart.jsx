import { useLayoutEffect, useRef, useState } from "react";
import { format } from "./dates";
import { useLocale } from "./locale";

export const powerSeries = {
  totals: [
    {index: 1, label: "Production", color: "--production"},
    {index: 2, label: "Consumption", color: "--consumption"},
  ],
  raw: [
    {index: 1, label: "Battery", color: "--battery"},
    {index: 2, label: "Home load", color: "--home"},
    {index: 3, label: "Grid", color: "--grid"},
    {index: 4, label: "Solar", color: "--solar"},
    {index: 5, label: "UPS load", color: "--ups"},
  ],
};

function draw(canvas, series, points, lines, mode, locale, t) {
  if (canvas.clientWidth === 0) return null;
  const {start: first, end: last, zone, bucket_seconds: bucket} = series;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const scale = window.devicePixelRatio || 1;
  canvas.width = width * scale;
  canvas.height = height * scale;
  const context = canvas.getContext("2d");
  const style = getComputedStyle(canvas);
  const color = (property) => style.getPropertyValue(property).trim();
  context.scale(scale, scale);
  context.font = "12px system-ui";
  const values = points.flatMap((point) => lines.map(({index}) => point[index])).filter(Number.isFinite);
  const min = Math.min(0, ...values);
  const max = Math.max(min + 0.1, ...values);
  const decimals = max - min < 1 ? 2 : 1;
  const tickNumber = new Intl.NumberFormat(locale, {
    minimumFractionDigits: decimals, maximumFractionDigits: decimals,
  });
  const left = 55, right = width - 18, top = 27, bottom = height - 33;
  const x = (stamp) => left + (stamp - first) / (last - first) * (right - left);
  const y = (value) => bottom - (value - min) / (max - min) * (bottom - top);
  const historicalGap = Math.max(mode === "raw" ? 1200 : 900, 2 * bucket);
  context.fillStyle = color("--muted-foreground");
  context.fillText("kW", 6, 15);
  for (let tick = 0; tick <= 4; tick++) {
    const value = min + tick * (max - min) / 4;
    context.strokeStyle = color("--border");
    context.beginPath();
    context.moveTo(left, y(value));
    context.lineTo(right, y(value));
    context.stroke();
    context.fillText(tickNumber.format(value), 5, y(value) + 4);
  }
  const ticks = width < 525 ? 2 : 4;
  for (let tick = 0; tick <= ticks; tick++) {
    const stamp = first + tick * (last - first) / ticks;
    const options = last - first > 93600
      ? {month: "short", day: "numeric"} : {hour: "2-digit", minute: "2-digit"};
    const label = format(stamp, zone, options, locale);
    context.fillText(label, Math.min(right - context.measureText(label).width,
                                     Math.max(left, x(stamp) - 25)), height - 9);
  }
  if (!values.length) {
    context.fillText(t("No readings for this interval"), left + 10, top + 24);
  }
  for (const line of lines) {
    context.strokeStyle = context.fillStyle = color(line.color);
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
      const maxGap = Number.isFinite(series.local_start) && previous?.stamp >= series.local_start
        ? 3 : historicalGap;
      const from = previous && stamp - previous.stamp <= maxGap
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
  return {left, right, top, bottom, x, y};
}

function nearestAxisReading(y, points, lines, position) {
  let nearest;
  let best = Infinity;
  for (const point of points) {
    for (const {index} of lines) {
      const value = point[index];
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

function nearestTimeReading(x, points, lines, position) {
  let nearest;
  let best = Infinity;
  for (const point of points) {
    if (!lines.some(({index}) => Number.isFinite(point[index]))) continue;
    const distance = Math.abs(x - position(point[0]));
    if (distance < best) {
      best = distance;
      nearest = point;
    }
  }
  return nearest;
}

function powerLabel(value, locale, signed = false) {
  if (!Number.isFinite(value)) return "—";
  return new Intl.NumberFormat(locale, {
    maximumFractionDigits: 3, signDisplay: signed ? "exceptZero" : "auto",
  }).format(value) + " kW";
}

export function PowerChart({ series, selection, onSelect, dark, now, mode = "totals" }) {
  const { locale, t } = useLocale();
  const lines = powerSeries[mode];
  const points = (mode === "raw" ? series.raw_points : series.points) ?? [];
  const canvas = useRef(null);
  const gesture = useRef(null);
  const [axis, setAxis] = useState(null);
  const [pointer, setPointer] = useState(null);
  const [preview, setPreview] = useState(null);
  useLayoutEffect(() => {
    const element = canvas.current;
    const redraw = () => setAxis(draw(element, series, points, lines, mode, locale, t));
    const observer = new ResizeObserver(redraw);
    observer.observe(element);
    redraw();
    return () => observer.disconnect();
  }, [series, points, lines, mode, dark, locale, t]);

  let reading;
  let latestHover = false;
  let hoverX;
  let hoverY;
  if (axis && pointer && !preview) {
    const bounds = canvas.current.getBoundingClientRect();
    hoverX = pointer.x - bounds.left;
    hoverY = pointer.y - bounds.top;
    if (hoverX >= 0 && hoverX <= axis.right && hoverY >= axis.top && hoverY <= axis.bottom) {
      reading = hoverX < axis.left
        ? nearestAxisReading(hoverY, points, lines, axis.y)
        : nearestTimeReading(hoverX, points, lines, axis.x);
      if (mode === "totals" && series.latest && Number.isFinite(now) && Math.abs(hoverX - axis.x(now)) <= 8) {
        reading = [series.latest.stamp, series.latest.production, series.latest.consumption];
        latestHover = true;
      }
    }
  }
  const [stamp, production, consumption] = reading ?? [];
  const delta = Number.isFinite(production) && Number.isFinite(consumption)
    ? Math.round((production - consumption) * 1000) / 1000 : NaN;
  const deltaColor = delta > 0 ? "text-emerald-300" : delta < 0 ? "text-red-300" : "";
  const tooltipX = reading && hoverX + 225 > axis.right ? hoverX - 220 : hoverX + 12;
  const tooltipHeight = mode === "raw" ? 160 : 100;
  const measuredStamp = mode === "raw" ? series.flow?.stamp : series.latest?.stamp;
  const highlight = preview ?? selection;

  function timeAt(clientX) {
    const x = clientX - canvas.current.getBoundingClientRect().left;
    const fraction = Math.max(0, Math.min(1, (x - axis.left) / (axis.right - axis.left)));
    return Math.ceil(series.start + fraction * (series.end - series.start));
  }

  function begin(event) {
    if (!axis || event.button !== 0 || !event.isPrimary) return;
    const bounds = canvas.current.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    gesture.current = {
      id: event.pointerId, x: event.clientX, start: timeAt(event.clientX),
      inPlot: x >= axis.left && x <= axis.right && y >= axis.top && y <= axis.bottom,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function move(event) {
    const current = gesture.current;
    if (current?.id === event.pointerId && current.inPlot &&
        Math.abs(event.clientX - current.x) >= 5) {
      const end = timeAt(event.clientX);
      setPreview([Math.min(current.start, end), Math.max(current.start, end)]);
    }
    setPointer({ x: event.clientX, y: event.clientY });
  }

  function cancel() {
    gesture.current = null;
    setPreview(null);
    setPointer(null);
  }

  function finish(event) {
    const current = gesture.current;
    if (current?.id !== event.pointerId) return;
    const dragged = current.inPlot && Math.abs(event.clientX - current.x) >= 5;
    const end = dragged ? timeAt(event.clientX) : current.start;
    cancel();
    onSelect(end === current.start ? null : [Math.min(current.start, end), Math.max(current.start, end)]);
  }

  return (
    <div className="relative">
      <canvas ref={canvas} className="block h-72 w-full cursor-crosshair touch-pan-y sm:h-86 lg:h-100" role="img"
        aria-label={t(mode === "raw" ? "Raw power chart label" : "Power chart label")}
        onPointerDown={begin} onPointerMove={move} onPointerUp={finish}
        onPointerLeave={() => setPointer(null)} onPointerCancel={cancel} onLostPointerCapture={cancel} />
      {axis && highlight && <span aria-hidden="true" data-slot="chart-selection"
        className="pointer-events-none absolute border-x border-production/60 bg-production/15"
        style={{ left: axis.x(highlight[0]), width: axis.x(highlight[1]) - axis.x(highlight[0]),
          top: axis.top, height: axis.bottom - axis.top }} />}
      {axis && now >= series.start && now < series.end &&
        <span data-slot="chart-now" className="pointer-events-none absolute border-l-2 border-dotted border-production"
          style={{ left: axis.x(now), top: axis.top, height: axis.bottom - axis.top }}>
          <span className="absolute left-1 top-0 whitespace-nowrap rounded bg-card px-1 text-xs font-medium text-surplus">
            <span className="block">{t("Now")} · {format(now, series.zone,
              { hour: "2-digit", minute: "2-digit", second: "2-digit" }, locale)}</span>
            {measuredStamp && <span className="block text-muted-foreground">{t("Measured {time}", {
              time: format(measuredStamp, series.zone,
                { hour: "2-digit", minute: "2-digit", second: "2-digit" }, locale),
            })}</span>}
          </span>
        </span>}
      {axis && Number.isFinite(series.local_start) && series.local_start >= series.start && series.local_start < series.end &&
        <span aria-hidden="true" className="pointer-events-none absolute border-l border-dashed border-primary/70"
          style={{ left: axis.x(series.local_start), top: axis.top, height: axis.bottom - axis.top }}>
          <span className="absolute -top-5 left-1 whitespace-nowrap text-xs text-muted-foreground">
            {t("Dongle")}
          </span>
        </span>}
      {reading && <>
        <span aria-hidden="true" className="pointer-events-none absolute border-l border-dashed border-production/60"
          style={{ left: axis.x(stamp), top: axis.top, height: axis.bottom - axis.top }} />
        <div role="tooltip" className="pointer-events-none absolute min-w-48 rounded-lg bg-tooltip px-3 py-2 text-sm text-tooltip-foreground shadow-lg"
          style={{ left: Math.max(0, tooltipX), top: Math.max(axis.top, Math.min(hoverY + 12, axis.bottom - tooltipHeight)) }}>
          <div className="mb-1 text-xs opacity-80">{format(stamp, series.zone, {
            dateStyle: "medium", timeStyle: "long",
          }, locale)}</div>
          {latestHover && series.latest_fetched_at && <div className="mb-1 text-xs opacity-80">
            {t("Fetched {time}", { time: format(series.latest_fetched_at, series.zone,
              { dateStyle: "medium", timeStyle: "long" }, locale) })}
          </div>}
          {lines.map(({index, label, color}) => <div key={label} className="flex items-center gap-1.5">
            <i aria-hidden="true" className="size-2 rounded-full" style={{ backgroundColor: `var(${color})` }} />
            {t(label)} · {powerLabel(reading[index], locale)}
          </div>)}
          {mode === "totals" && <div className={`mt-1 font-semibold ${deltaColor}`}>
            {t("Delta")} · {powerLabel(delta, locale, true)}
          </div>}
        </div>
      </>}
    </div>
  );
}
