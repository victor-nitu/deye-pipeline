import { Sun, Zap } from "lucide-react";
import { Display, Reading } from "../Display";
import { Wire } from "../Wire";

export const template = { id: "orbit", name: "Solar Dial", order: 2 };

export default function SolarDial({ flow, items, capacity, watts, t, homeTotal }) {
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
