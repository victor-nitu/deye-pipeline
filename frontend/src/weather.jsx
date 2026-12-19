import { useEffect, useState } from "react";
import { Sun, Zap, Sunrise } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { format } from "./dates";
import { useLocale } from "./locale";

export function Weather({ station, api, onExpired }) {
  const { t, locale } = useLocale();
  const [data, setData] = useState(null);
  const [selection, select] = useState(null);
  const [error, setError] = useState(false);
  const [revision, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const result = await api(`/api/stations/${station.id}/weather`, { signal: controller.signal });
        setData(result);
        setError(false);
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (failure.status === 401) onExpired();
        else setError(true);
      }
    }
    load();
    const timer = setInterval(load, 15 * 60 * 1000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [station.id, api, onExpired, revision]);

  const warning = error && <div role="alert" className="flex items-center gap-3">
    {t("Solar forecast unavailable.")}
    <Button variant="outline" onClick={() => retry(revision + 1)}>{t("Retry")}</Button>
  </div>;
  if (!data) return warning || <p role="status">{t("Loading…")}</p>;
  const number = (v, digits = 1) => v.toLocaleString(locale, { maximumFractionDigits: digits });
  const time = stamp => format(stamp, station.zone, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, locale);
  const date = day => format(day.hours[0].stamp, station.zone, { weekday: "short", day: "numeric", month: "short" }, locale);
  const day = data.days.find(d => d.date === selection) ??
    data.days.find(d => d.hours.some(h => h.stamp + 3600 > Date.now() / 1000 && h.watts > 0)) ?? data.days[0];
  const hours = day.hours.filter(h => h.watts > 0 || h.sun > 0);
  const peak = hours.reduce((best, h) => !best || best.watts < h.watts ? h : best, null);
  const { history, weights, errors, combined_error } = data.scores;
  const ranked = Object.keys(weights).sort((a, b) => errors[a] - errors[b]);
  const estimates = day.providers.map(p => p.energy);
  return <section className="grid gap-4">
    {warning}
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="text-xl font-semibold">{t("Solar forecast")}</h2>
      <span className="text-sm text-muted-foreground">{data.stale && t("Cached forecast") + " · "}
        {t("Updated")} {time(data.updated)} · {station.zone}</span>
    </div>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5 [&>button:last-child:nth-child(odd)]:max-sm:col-span-2">
      {data.days.map(d => <button key={d.date} type="button" aria-pressed={day === d} onClick={() => select(d.date)}
        className="rounded-xl border border-border bg-card p-3 text-left tabular-nums hover:bg-muted aria-pressed:border-production aria-pressed:bg-production/10">
        <span className="block text-sm">{date(d)}</span>
        <strong className="my-1 block text-lg">{number(d.energy)} kWh</strong>
        <span className="flex items-center gap-1 text-sm text-muted-foreground"><Sun className="size-4 text-amber-500" />{number(d.sun)} h</span>
      </button>)}
    </div>
    <Card className="gap-5 p-4 sm:p-6">
      <h3 className="font-semibold">{date(day)} · {t("Full-day estimate")}</h3>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {[[Zap, "Forecast production", number(day.energy) + " kWh"],
          [Sunrise, "Bright sunshine", number(day.sun) + " h"],
          [Sun, "Peak irradiance", number(day.peak, 0) + " W/m²"]].map(([Icon, title, value]) =>
          <div key={title} className="flex items-center gap-3">
            <Icon className="size-6 text-production" />
            <div><p className="text-sm text-muted-foreground">{t(title)}</p>
              <strong className="text-2xl tabular-nums">{value}</strong></div>
          </div>)}
      </div>
      {peak && <p className="text-sm">{t("Strongest sunlight")} · {time(peak.stamp)}–{time(peak.stamp + 3600)}</p>}
      <table className="w-full text-right text-sm tabular-nums">
        <thead className="text-muted-foreground"><tr><th className="text-left">{t("Hour")}</th>
          <th>{t("Sun")} · min</th><th>W/m²</th><th>kWh</th></tr></thead>
        <tbody>{hours.map(h => <tr key={h.stamp} className="border-t border-border">
          <th className="py-2 text-left font-medium">{time(h.stamp)}</th>
          <td>{number(h.sun * 60, 0)}</td>
          <td className="w-2/5 pl-3"><div className="relative py-0.5 pr-1">
            <div className="absolute inset-y-0 left-0 rounded bg-amber-500/30"
              style={{ width: (100 * h.watts / Math.max(1, day.peak)) + "%" }} />
            <span className="relative">{number(h.watts, 0)}</span>
          </div></td>
          <td>{number(h.energy, 2)}</td>
        </tr>)}</tbody>
      </table>
      <p className="text-sm text-muted-foreground">{t("solarHoursNote")}</p>
    </Card>
    <Card className="gap-3 p-4 sm:p-6">
      <h3 className="font-semibold">{t("Model comparison")} · {number(Math.min(...estimates))}–{number(Math.max(...estimates))} kWh</h3>
      {day.providers.map(p => <div key={p.name} className="flex flex-wrap justify-between gap-1 border-t border-border pt-2 text-sm tabular-nums">
        <strong>{p.name} · {number(p.weight * 100)}%</strong><span>{number(p.sun)} h · {number(p.peak, 0)} W/m² · {number(p.energy)} kWh</span>
      </div>)}
      <p className="text-sm text-muted-foreground">{data.calibration_days
        ? t("solarCalibration", { days: data.calibration_days })
        : t("solarFallback", { capacity: number(data.capacity) })}{" "}
        <a className="underline" href="https://open-meteo.com/en/docs" target="_blank" rel="noreferrer">Open-Meteo</a>
      </p>
    </Card>
    <Card className="gap-3 p-4 sm:p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">{t("Day-ahead accuracy")}</h3>
        <span className="text-sm text-muted-foreground">{t("Saved forecasts")} · {data.saved_runs}</span>
      </div>
      <p className="text-sm text-muted-foreground">{t("scoreMethod", { count: history.length })}</p>
      <table className="w-full text-right text-sm tabular-nums">
        <thead className="text-muted-foreground"><tr><th className="text-left">{t("Model")}</th>
          <th>{t("Mean absolute error")}</th><th>{t("Weight")}</th></tr></thead>
        <tbody>{ranked.map(name => <tr key={name} className="border-t border-border">
          <th className="py-2 text-left font-medium">{name}</th>
          <td>{errors[name] == null ? "—" : number(errors[name], 2) + " kWh"}</td>
          <td>{number(weights[name] * 100)}%</td>
        </tr>)}
        {combined_error != null && <tr className="border-t border-border font-semibold">
          <th className="py-2 text-left">{t("Combined")}</th><td>{number(combined_error, 2)} kWh</td><td>—</td>
        </tr>}</tbody>
      </table>
      {!history.length ? <p className="text-sm text-muted-foreground">{t("scorePending")}</p> :
        <details>
          <summary className="cursor-pointer text-sm font-medium">{t("Forecast vs actual")} · kWh</summary>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full whitespace-nowrap text-right text-sm tabular-nums">
              <thead><tr><th className="text-left">{t("Date")}</th><th>{t("Actual")}</th>
                <th className="px-2">{t("Combined")}</th>
                {ranked.map(name => <th className="px-2" key={name}>{name}</th>)}</tr></thead>
              <tbody>{history.map(row => <tr key={row.date} className="border-t border-border">
                <td className="py-2 pr-3 text-left">{row.date}</td>
                <td className="font-semibold">{number(row.actual, 2)}</td>
                <td className="px-2">{number(row.combined, 2)}</td>
                {ranked.map(name => <td className="px-2" key={name}>{number(row.forecasts[name], 2)}</td>)}
              </tr>)}</tbody>
            </table>
          </div>
        </details>}
    </Card>
  </section>;
}
