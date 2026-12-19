import { Display, Reading } from "../Display";
import { Wire } from "../Wire";
import site from "./site.svg";

export const template = { id: "homestead", name: "Homestead", order: 3 };

function Platform({ x, y, w, d }) {
  const edges = `0,0 ${w},${-w/2} ${w-d},${-(w+d)/2} ${-d},${-d/2}`;
  return <g transform={`translate(${x} ${y})`}>
    <polygon points={edges} fill="light-dark(#b6cfc6, #28493f)" />
    <polygon points={edges} transform="translate(0 -10)" fill="light-dark(#e1eee6, #3e5b55)" />
  </g>;
}

export default function Homestead({ flow, items, homeTotal }) {
  return <Display height={430} smallHeight={510} className="rounded-xl bg-[linear-gradient(27deg,transparent_49%,var(--muted)_50%,transparent_51%),linear-gradient(-27deg,transparent_49%,var(--muted)_50%,transparent_51%)] bg-size-[70px_35px]">
    {small => <>
      <g transform={small ? "translate(-18 -82) scale(.5)" : "translate(-19 -150)"}>
        <Platform x={265} y={478} w={173} d={217} />
        <Platform x={544} y={403} w={74} d={85} />
        <Platform x={742} y={334} w={76} d={80} />
        <Platform x={740} y={523} w={86} d={99} />
        <Wire d="M348 290L399 264Q405 261 411 264L542 329" color="light-dark(#e6a023, #ffc450)" value={flow.solar} width={5} />
        <Wire d="M741 274L565 364" color="light-dark(#508bcb, #86bdff)" value={flow.grid} width={5} />
        <Wire d="M730 459L552 370" color="light-dark(#169770, #53e4ad)" value={flow.battery} width={5} />
        <Wire d="M523 366L441 407Q434 411 426 407L371 380" color="light-dark(#9673cf, #c6a5ff)" value={homeTotal} width={5} />
        <image href={site} x="40" y="160" width="800" height="380" />
        <g transform="matrix(1 .5 0 1 679 382)">
          {Number.isFinite(flow.battery_soc) && Array.from({ length: Math.round(flow.battery_soc * 6 / 100) }, (_, i) =>
            <rect key={i} x="19" y={66 - i * 7} width="26" height="5" rx="1" fill="light-dark(#158665, #6fffc3)" />)}
        </g>
      </g>
      {[
        ["solar", "light-dark(#c37900, #ffce75)", 20, 32], ["grid", "light-dark(#508bcb, #86bdff)", 811, 74],
        ["home", "light-dark(#9673cf, #c6a5ff)", 36, 335], ["battery", "light-dark(#169770, #53e4ad)", 810, 266],
      ].map(([id, color, x, y], i) => <Reading key={id} hideNote={!small && id === "solar"} {...{id, items, small, color}}
        x={small ? 12 + i % 2 * 201 : x} y={small ? 267 + Math.floor(i / 2) * 112 : y} />)}
      <g textAnchor="middle" fill="currentColor" transform={small ? "translate(200 218)" : "translate(521 302)"}>
        <text fontSize="18" fontWeight="600">{items.gap[0]}</text>
        <text y="22" fontSize="15" fill="var(--muted-foreground)">{items.gap[2]} · {items.gap[1]}</text>
      </g>
    </>}
  </Display>;
}
