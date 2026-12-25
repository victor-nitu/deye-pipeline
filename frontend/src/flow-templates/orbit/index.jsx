import { Sun, Zap } from "lucide-react";
import { Display, Reading } from "../Display";
import { Wire } from "../Wire";

export const template = { id: "orbit", name: "Solar Dial", order: 0 };

const ringRadius = 105;
const halfArcLength = ringRadius * 140 * Math.PI / 180;

function ringArc(start, end) {
  const point = angle => [ringRadius * Math.sin(angle * Math.PI / 180),
    -ringRadius * Math.cos(angle * Math.PI / 180)];
  const [x1, y1] = point(start);
  const [x2, y2] = point(end);
  return `M${x1} ${y1} A${ringRadius} ${ringRadius} 0 0 1 ${x2} ${y2}`;
}

function ForecastRing({ forecastKwh, producedKwh, locale, t }) {
  const forecast = Number.isFinite(forecastKwh) && forecastKwh > 0 ? forecastKwh : null;
  const produced = Number.isFinite(producedKwh) ? Math.max(0, producedKwh) : null;
  const progress = forecast && produced != null ? produced / forecast : 0;
  const forecastLabel = forecast == null ? "—" : new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1, maximumFractionDigits: 1,
  }).format(Math.ceil(forecast * 10 - 1e-9) / 10);
  const legendWidth = Math.max(21, forecastLabel.length * 5 + 6);
  return <g role="img" aria-label={`${t("Forecast production")}: ${forecast == null ? "—" : `${forecastLabel} kWh`}. ${t("Production")}: ${produced == null ? "—" : `${produced.toFixed(1)} kWh`}.`}>
    <path d={ringArc(-140, 0)} fill="none" stroke="light-dark(#d5dfe6, #344451)" strokeWidth="3" />
    <path d={ringArc(0, 140)} fill="none" stroke="light-dark(#d5dfe6, #344451)" strokeWidth="3" />
    {progress > 0 && <path d={ringArc(-140, 0)} fill="none"
      stroke="light-dark(#ad8249, #c9ab7f)" strokeWidth="3"
      strokeDasharray={`${Math.min(progress, 1) * halfArcLength} ${halfArcLength}`}
      className="motion-safe:transition-[stroke-dasharray] motion-safe:duration-700" />}
    {progress > 1 && <path d={ringArc(0, 140)} fill="none"
      stroke="light-dark(#b58372, #c99a8b)" strokeWidth="3"
      strokeDasharray={`${Math.min(progress - 1, 1) * halfArcLength} ${halfArcLength}`}
      className="motion-safe:transition-[stroke-dasharray] motion-safe:duration-700" />}
    <path d="M0 -101V-109" stroke="light-dark(#a48153, #c9ab7f)" strokeWidth="1.5" />
    <rect x={-legendWidth / 2} y="-121" width={legendWidth} height="12" rx="6"
      fill="light-dark(#ffffff, #101c27)" />
    <text y="-112" textAnchor="middle" fontSize="9" fontWeight="600"
      fill="light-dark(#8a6c45, #d9b990)">{forecastLabel}</text>
  </g>;
}

export default function SolarDial({ flow, items, capacity, watts, t, homeTotal,
  forecastKwh, producedKwh, locale }) {
  const ratio = capacity > 0 && Number.isFinite(flow.solar) ? flow.solar / (capacity * 1000) : null;
  return <Display className="rounded-2xl bg-[#f3f7fb] text-[#142f43] dark:bg-[#0d151e] dark:text-[#edf5ff]" smallHeight={560}>
    {small => <>
      {[
        ["grid", "light-dark(#3572b4, #89bcff)", flow.grid, "M221 100H285Q320 100 350 140L399 188", "M85 114V162L142 220"],
        ["home", "light-dark(#8256b8, #beabff)", homeTotal, "M601 188L650 140Q680 100 715 100H755", "M258 220L315 162V130"],
        ["battery", "light-dark(#0a8266, #63e4c4)", flow.battery, "M221 320H285Q320 320 350 280L399 232", "M85 419V388L142 330"],
        ["gap", "light-dark(#52697e, #a2b8cd)", null, "M601 232L650 280Q680 320 715 320H755", "M258 330L315 388V419"],
      ].map(([id,color,value,d,mobile],i) => <g key={id}>
        <Wire value={value} color={color} d={small ? mobile : d} />
        <Reading {...{items, id, small, color}} muted="light-dark(#476075, #a6bace)"
          x={small ? 18 + i % 2 * 191 : 35 + i % 2 * 723}
          y={small ? 37 + Math.floor(i / 2) * 422 : 70 + Math.floor(i / 2) * 216} />
      </g>)}
      <g transform={small ? "translate(200 275) scale(.8)" : "translate(500 210)"} textAnchor="middle">
        <circle r="146" fill="light-dark(#e0eaf2, #162330)" />
        <circle r="117" fill="light-dark(#ffffff, #101c27)" />
        {Array.from({ length: 96 }, (_, i) => <path key={i} transform={`rotate(${-140 + i * 280 / 95})`}
          d="M0 -123V-135" strokeWidth="3" strokeLinecap="round" stroke={i < Math.round(ratio * 96) ? "light-dark(#995606, #ffd379)" : "light-dark(#acbdcd, #374652)"} />)}
        <ForecastRing forecastKwh={forecastKwh} producedKwh={producedKwh} locale={locale} t={t} />
        <Sun x="-17" y="-88" size="34" color="light-dark(#995606, #ffd379)" />
        <text y="-25" fill="light-dark(#476075, #a6bace)" fontSize="19">{items.solar[0]}</text>
        <text y="28" fontWeight="650" fontSize="40" fill="currentColor">{items.solar[1]}</text>
        <text y="64" fill="light-dark(#995606, #ffd379)" fontSize="17">{ratio == null ? items.solar[2]
          : `${Math.round(ratio * 100)}% ${t("of")} ${watts(capacity * 1000)}`}</text>
        <Zap x="-12" y="106" size="24" color="light-dark(#995606, #ffd379)" />
      </g>
    </>}
  </Display>;
}
