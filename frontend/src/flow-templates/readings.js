export function power(value, locale) {
  if (!Number.isFinite(value)) return "—";
  const magnitude = Math.abs(value);
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: magnitude >= 1000 ? 2 : 0 });
  return magnitude >= 1000 ? `${number.format(value / 1000)} kW` : `${number.format(value)} W`;
}

export function readings(flow, capacity, locale, t) {
  const { solar, battery, battery_soc, grid, home, ups } = flow;
  const homeTotal = [ups, home].every(Number.isFinite) ? ups + home : null;
  const gap = [solar, grid, battery, homeTotal].every(Number.isFinite)
    ? solar + grid + battery - homeTotal : null;
  const soc = Number.isFinite(battery_soc) ? Math.round(battery_soc) + "%" : null;
  const watts = value => power(value, locale);
  const magnitude = value => watts(Number.isFinite(value) ? Math.abs(value) : null);
  const status = (value, positive, negative) => !Number.isFinite(value) ? "—"
    : t(value === 0 ? "Idle" : value > 0 ? positive : negative);
  const items = {
    solar: [t("Solar"), watts(solar), status(solar, "Generating", "Idle")],
    grid: [t("Grid"), magnitude(grid), status(grid, "Importing", "Exporting")],
    battery: [t("Battery"), magnitude(battery), [status(battery, "Discharging", "Charging"), soc].filter(Boolean).join(" · ")],
    home: [t("Home total"), watts(homeTotal), `UPS ${watts(ups)} · ${t("Other")} ${watts(home)}`],
    gap: [t("Inverter"), watts(gap), t("Balance gap")],
  };
  return { flow, capacity, locale, t, watts, homeTotal, soc, items };
}
