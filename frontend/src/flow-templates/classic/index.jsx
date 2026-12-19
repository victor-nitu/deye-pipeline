import { power } from "../readings";
import { BatteryCharging, Cable, House, PlugZap, Sun, Zap } from "lucide-react";

export const template = { id: "classic", name: "Classic Flow", order: 0 };

function FlowLink({ path, reversePath, value, color }) {
  const active = Number.isFinite(value) && Math.abs(value) >= 1;
  const direction = value < 0 && reversePath ? reversePath : path;
  return <g>
    <path d={path} fill="none" stroke="var(--muted-foreground)" strokeWidth="1.5"
      strokeDasharray="6 6" opacity="0.7" />
    {active && <circle r="3.5" fill={color} className="motion-reduce:hidden">
      <animateMotion dur="2.7s" repeatCount="indefinite" path={direction} />
    </circle>}
  </g>;
}

function FlowNode({ x, y, icon: Icon, label, value, detail, locale, accent }) {
  return <g>
    <rect x={x - 22} y={y - 22} width="44" height="44" rx="11"
      fill="var(--card)" stroke={accent ? "var(--production)" : "var(--border)"} strokeWidth="2" />
    <Icon x={x - 12} y={y - 12} width="24" height="24" color={accent ? "var(--production)" : "var(--foreground)"}
      strokeWidth="2" />
    {value !== undefined && <text x={x} y={y + 40} textAnchor="middle" fill="var(--foreground)"
      fontSize="15" fontWeight="700">{power(value, locale)}</text>}
    <text x={x} y={y + (value === undefined ? 40 : 57)} textAnchor="middle"
      fill="var(--muted-foreground)" fontSize="13">{label}</text>
    {detail && <text x={x} y={y + 73} textAnchor="middle" fill="var(--production)"
      fontSize="12">{detail}</text>}
  </g>;
}

export default function Classic({ flow, locale, t, homeTotal, soc }) {
  const battery = flow.battery;
  return <svg viewBox="0 0 480 360" role="img" aria-label={t("Solar energy flow between the inverter, grid, battery and loads")}
        className="mx-auto block w-full max-w-160 overflow-visible">
        <FlowLink path="M 78 80 H 140 Q 152 80 152 92 V 172 Q 152 184 164 184 H 214"
          value={flow.solar} color="var(--production)" />
        <FlowLink path="M 402 80 H 340 Q 328 80 328 92 V 172 Q 328 184 316 184 H 266"
          reversePath="M 266 184 H 316 Q 328 184 328 172 V 92 Q 328 80 340 80 H 402"
          value={flow.grid} color="var(--consumption)" />
        <FlowLink path="M 78 280 H 140 Q 152 280 152 268 V 215 Q 152 203 164 203 H 214"
          reversePath="M 214 203 H 164 Q 152 203 152 215 V 268 Q 152 280 140 280 H 78"
          value={battery} color="var(--production)" />
        <FlowLink path="M 240 212 V 258" value={flow.ups} color="var(--consumption)" />
        <FlowLink path="M 266 203 H 316 Q 328 203 328 215 V 236 Q 328 248 340 248 H 412 Q 424 248 424 258"
          value={flow.home} color="var(--consumption)" />
        <FlowLink path="M 262 280 H 402" value={flow.ups} color="var(--consumption)" />
        {Number.isFinite(flow.home) && <text x="378" y="235" textAnchor="middle"
          fill="var(--muted-foreground)" fontSize="12">
          {power(flow.home, locale)}
        </text>}
        <FlowNode x={56} y={80} icon={Sun} label={t("Solar")} value={flow.solar} locale={locale} />
        <FlowNode x={424} y={80} icon={Cable} label={t("Grid")} value={flow.grid} locale={locale} />
        <FlowNode x={240} y={190} icon={Zap} label={t("Inverter")} locale={locale} accent />
        <FlowNode x={56} y={280} icon={BatteryCharging} label={t("Battery")} value={battery}
          detail={soc} locale={locale} />
        <FlowNode x={240} y={280} icon={PlugZap} label={t("UPS load")} value={flow.ups} locale={locale} />
        <FlowNode x={424} y={280} icon={House} label={t("Home total")} value={homeTotal} locale={locale} />
      </svg>;
}
