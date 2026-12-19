import { Zap } from "lucide-react";
import { Display, Reading } from "../Display";
import { Wire } from "../Wire";

export const template = { id: "circuit", name: "Circuit", order: 1 };

export default function Circuit({ flow, items, soc, homeTotal }) {
  return <Display className="rounded-xl bg-[radial-gradient(var(--border)_1px,transparent_1px)] bg-size-[20px_20px]">
    {small => <>
      {[
        ["solar", "light-dark(#e7a12d, #ffc45c)", flow.solar, "M285 110H355Q395 110 395 150V166Q395 190 420 190H450", "M99 142V187Q99 225 145 225"],
        ["grid", "light-dark(#518cc9, #8fc5ff)", flow.grid, "M285 310H355Q395 310 395 270V254Q395 230 420 230H450", "M99 348V305Q99 265 145 265"],
        ["battery", "light-dark(#16a379, #63e4b7)", flow.battery, "M715 110H645Q605 110 605 150V166Q605 190 580 190H550", "M301 142V187Q301 225 255 225"],
        ["home", "light-dark(#9472cb, #c6a5ff)", homeTotal, "M550 230H580Q605 230 605 254V270Q605 310 645 310H715", "M255 265Q301 265 301 305V348"],
      ].map(([id, color, value, d, mobile], i) => {
        const x = small ? 5 + Math.floor(i / 2) * 202 : 25 + Math.floor(i / 2) * 690;
        const y = small ? 10 + i % 2 * 338 : 35 + i % 2 * 200;
        return <g key={id}>
          <Wire value={value} d={small ? mobile : d} color={color} />
          <rect x={x} y={y} width={small ? 188 : 260} height={small ? 132 : 150} rx="17" fill="var(--card)" stroke="var(--border)" />
          <Reading {...{ items, id, small, color }} x={x + (small ? 12 : 20)} y={y + (small ? 32 : 41)} />
          {id === "battery" && soc && <g transform={`translate(${x+16} ${y+(small ? 108 : 128)})`}>
            <rect width="100" height="6" rx="3" fill="var(--border)" />
            <rect width={flow.battery_soc} height="6" rx="3" fill={color} />
          </g>}
        </g>;
      })}
      <g transform={small ? "translate(200 245)" : "translate(500 210)"} textAnchor="middle" fill="white">
        <rect x="-82" y="-68" width="164" height="136" rx="22" stroke="var(--production)" fill="light-dark(#155842, #103d34)" />
        <Zap x="-14" y="-51" size="28" color="light-dark(#bdffcf, #85ffd0)" />
        <text y="3" fontSize="19" fontWeight="600">{items.gap[0]}</text>
        <text y="27" fontSize="14" fill="light-dark(#bfe1d4, #b0e1ce)">{items.gap[2]}</text>
        <text y="47" fontSize="16">{items.gap[1]}</text>
      </g>
    </>}
  </Display>;
}
