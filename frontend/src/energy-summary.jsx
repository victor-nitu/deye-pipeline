import { useState } from "react";
import { Input } from "@/components/ui/input";
import { format } from "./dates";
import { useLocale } from "./locale";

const fields = [
  ["production", "Production"], ["consumption", "Consumption"],
  ["grid_import", "Grid import"], ["total_export", "Grid export"],
  ["charge", "Battery charging"], ["discharge", "Battery discharge"],
];

export function EnergySummary({ totals, zone }) {
  const { locale, t } = useLocale();
  const [rate, setRate] = useState(() => {
    try { return localStorage.getItem("deye_ron_kwh") ?? ""; } catch { return ""; }
  });
  const price = rate.trim() ? Number(rate.replace(",", ".")) : NaN;
  const valid = Number.isFinite(price) && price >= 0;
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
  const kWh = value => Number.isFinite(value) ? number.format(value) : "—";
  const percent = value => new Intl.NumberFormat(locale, {
    style: "percent", maximumFractionDigits: 1,
  }).format(value);
  const coverage = seconds => totals.elapsed_seconds
    ? percent(Math.min(1, seconds / totals.elapsed_seconds)) : "—";
  const counters = totals.counters;
  const difference = counters?.consumption != null && totals.consumption != null
    ? counters.consumption - totals.consumption : null;
  const flow = totals.flow_production != null;
  const metrics = [
    ["Direct solar use", totals.direct_solar_use], ["Solar surplus", totals.surplus],
    ["Solar to battery", totals.solar_to_battery], ["Solar grid export", totals.grid_export],
    ["Solar battery use", totals.battery_solar_use], ["Battery loss estimate", totals.conversion_loss],
    ["Energy balance residual", totals.residual], ["Avoided grid energy", totals.savings],
  ];
  return <section className="mt-5 grid gap-3">
    <h3 className="text-sm font-semibold">{t("Energy comparison")} · kWh</h3>
    <p className="text-sm text-muted-foreground">
      {t("Time coverage")} · {t("Station")} {coverage(totals.station_seconds)} · {t("Inverter")} {coverage(totals.flow_seconds)}
    </p>
    <div className="overflow-x-auto">
      <table className="w-full text-right text-sm tabular-nums">
        <thead><tr className="text-muted-foreground">
          <th className="text-left">{t("Energy")}</th><th>{t("Station")}</th>
          <th>{t("Inverter estimate")}</th>{counters && <th>{t("Daily counter")}</th>}
        </tr></thead>
        <tbody>{fields.map(([key, label], index) => (
          <tr key={key} className="border-t border-border">
            <th className="py-2 text-left font-medium">{t(label)}</th>
            <td>{index < 2 ? kWh(totals[key]) : "—"}</td>
            <td>{kWh(totals[index < 2 ? "flow_" + key : key])}</td>
            {counters && <td>{kWh(counters[key])}</td>}
          </tr>
        ))}</tbody>
      </table>
    </div>
    <p className="text-xs text-muted-foreground">
      {t("Station delta")} {kWh(totals.delta)} kWh
      {counters && <> · {t("Daily counter")} {format(counters.stamp, zone, { dateStyle: "medium", timeStyle: "short" }, locale)}</>}
    </p>
    {difference != null && <p className="text-sm">
      {t("Counter minus station consumption")} <strong>{kWh(difference)} kWh</strong>
    </p>}
    <h3 className="text-sm font-semibold">{t(flow ? "Inverter estimate" : "Station")} · kWh</h3>
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {metrics.map(([label, value]) => <div key={label} className={`rounded-lg p-3 ${label === "Avoided grid energy" ? "bg-production/15" : "bg-muted"}`}>
        <dt className="text-sm text-muted-foreground">{t(label)}</dt>
        <dd className="text-lg font-semibold tabular-nums">{kWh(value)}</dd>
      </div>)}
    </dl>
    <div className="flex flex-wrap items-end gap-4">
      <label className="grid gap-1 text-sm">{t("Import tariff")} (RON/kWh)
        <Input className="w-36" inputMode="decimal" placeholder="—" value={rate}
          aria-invalid={!!rate && !valid}
          onChange={event => {
            const value = event.target.value;
            setRate(value);
            try { localStorage.setItem("deye_ron_kwh", value); } catch { /* session only */ }
          }} />
      </label>
      <p className="pb-2 text-sm">{t("Estimated bill savings")} · <strong>
        {valid && totals.savings != null ? new Intl.NumberFormat(locale, {
          style: "currency", currency: "RON", currencyDisplay: "code",
        }).format(price * totals.savings) : "—"}
      </strong></p>
    </div>
    <p className="text-sm text-muted-foreground">{t("energyTotalsNote", { efficiency: percent(totals.efficiency) })}</p>
  </section>;
}
