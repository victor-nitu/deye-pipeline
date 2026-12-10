import { useMemo, useState } from "react";
import { sankey, sankeyJustify, sankeyLinkHorizontal } from "d3-sankey";
import { CollapsibleCard } from "./collapsible-card";
import { useLocale } from "./locale";

const sources = [
  { id: "solar", label: "Solar generation", color: "--production" },
  { id: "grid", label: "Grid import", color: "--grid" },
  { id: "prior_solar", label: "Solar stored before interval", color: "--production" },
  { id: "prior_other", label: "Other battery carried in", color: "--muted-foreground" },
  { id: "unaccounted", label: "Unaccounted input", color: "--muted-foreground" },
];
const storage = { id: "battery", label: "Battery storage", color: "--battery" };
const destinations = [
  { id: "home", label: "Home use", color: "--consumption" },
  { id: "export", label: "Grid export", color: "--grid" },
  { id: "stored", label: "Stored for later", color: "--battery" },
  { id: "other", label: "Unaccounted / conversion losses", color: "--muted-foreground" },
];
const definitions = [...sources, storage, ...destinations];
const byId = Object.fromEntries(definitions.map((node) => [node.id, node]));
const path = sankeyLinkHorizontal();

function layout(links) {
  const valid = (links ?? []).filter(({ source, target, value }) =>
    byId[source] && byId[target] && Number.isFinite(value) && value > 0);
  if (!valid.length) return null;
  const present = new Set(valid.flatMap(({ source, target }) => [source, target]));
  return sankey()
    .nodeId((node) => node.id)
    .nodeWidth(16)
    .nodePadding(22)
    .nodeAlign(sankeyJustify)
    .nodeSort(null)
    .linkSort(null)
    .extent([[190, 24], [895, 456]])({
      nodes: definitions.filter(({ id }) => present.has(id)).map((node) => ({ ...node })),
      links: valid.map((link) => ({ ...link })),
    });
}

function labelPositions(nodes) {
  const sorted = [...nodes].sort((a, b) => a.y0 - b.y0);
  const positions = sorted.map((node) => (node.y0 + node.y1) / 2);
  for (let index = 1; index < positions.length; index++) {
    positions[index] = Math.max(positions[index], positions[index - 1] + 36);
  }
  if (positions.at(-1) > 445) {
    positions[positions.length - 1] = 445;
    for (let index = positions.length - 2; index >= 0; index--) {
      positions[index] = Math.min(positions[index], positions[index + 1] - 36);
    }
  }
  return Object.fromEntries(sorted.map((node, index) => [node.id, positions[index]]));
}

export function EnergySankey({ totals, open, onToggle, id, className = "" }) {
  const { locale, t } = useLocale();
  const [hovered, setHovered] = useState(null);
  const [selected, setSelected] = useState(null);
  const graph = useMemo(() => layout(totals?.flow_links), [totals?.flow_links]);
  const leftLabels = graph && labelPositions(graph.nodes.filter((node) =>
    sources.some(({ id: source }) => source === node.id)));
  const rightLabels = graph && labelPositions(graph.nodes.filter((node) =>
    destinations.some(({ id: target }) => target === node.id)));
  const keyOf = (link) => `${link.source.id}:${link.target.id}`;
  const active = graph?.links.find((link) => keyOf(link) === (hovered ?? selected));
  const energy = (value) => `${new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(value)} kWh`;
  const details = (link) => `${t(link.source.label)} → ${t(link.target.label)} · ${energy(link.value)}`;

  return <CollapsibleCard id={id} title={<h2>{t("Where energy went")}</h2>}
    open={open} onToggle={onToggle} className={className}>
    {graph ? <>
      <div className="min-h-7 text-sm font-medium" role="status" aria-live="polite">
        {active ? details(active) : t("Hover or tap a flow for its energy total.")}
      </div>
      <div className="overflow-x-auto" tabIndex={0} aria-label={t("Scrollable energy flow diagram")}>
        <svg viewBox="0 0 1200 480" className="block w-full min-w-[960px]" role="group"
          aria-label={t("Estimated energy flows in kilowatt-hours")}>
          {graph.links.map((link) => {
            const key = keyOf(link);
            const focused = key === (hovered ?? selected);
            return <g key={key}>
              <path d={path(link)} fill="none" stroke={`var(${link.source.color})`}
                strokeWidth={Math.max(0.7, link.width)} strokeOpacity={focused ? 0.75 : 0.33} />
              <path d={path(link)} fill="none" stroke="transparent"
                strokeWidth={Math.max(12, link.width)} className="cursor-pointer"
                role="button" tabIndex={0} aria-label={details(link)}
                onPointerEnter={() => setHovered(key)} onPointerLeave={() => setHovered(null)}
                onFocus={() => setHovered(key)} onBlur={() => setHovered(null)}
                onClick={() => setSelected(selected === key ? null : key)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    setSelected(selected === key ? null : key);
                  }
                }}>
                <title>{details(link)}</title>
              </path>
            </g>;
          })}
          {graph.nodes.map((node) => {
            if (node.id === "battery") return <g key={node.id}>
              <rect x={node.x0} y={node.y0} width={node.x1 - node.x0}
                height={Math.max(1, node.y1 - node.y0)} fill={`var(${node.color})`} rx="2" />
              <text x={(node.x0 + node.x1) / 2} y={Math.max(15, node.y0 - 8)} textAnchor="middle"
                stroke="var(--card)" strokeWidth="3" paintOrder="stroke"
                className="fill-foreground text-[13px] font-medium">
                {t(node.label)} · {energy(node.value)}
              </text>
            </g>;
            const left = sources.some(({ id: source }) => source === node.id);
            const x = left ? node.x0 - 10 : node.x1 + 10;
            const center = (node.y0 + node.y1) / 2;
            const y = (left ? leftLabels : rightLabels)[node.id];
            return <g key={node.id}>
              <rect x={node.x0} y={node.y0} width={node.x1 - node.x0}
                height={Math.max(1, node.y1 - node.y0)} fill={`var(${node.color})`} rx="2" />
              {Math.abs(y - center) > 6 && <path d={`M ${left ? node.x0 : node.x1} ${center} L ${x} ${y}`}
                fill="none" stroke="var(--muted-foreground)" strokeWidth="1" />}
              <text x={x} y={y - 3} textAnchor={left ? "end" : "start"}
                className="fill-foreground text-[13px] font-medium">{t(node.label)}</text>
              <text x={x} y={y + 13} textAnchor={left ? "end" : "start"}
                className="fill-muted-foreground text-[12px]">{energy(node.value)}</text>
            </g>;
          })}
        </svg>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{t("energyFlowNote")}</p>
    </> : <p role="status" className="py-10 text-center text-sm text-muted-foreground">
      {t(totals ? "No usable inverter flow readings for this interval." : "Loading energy flows…")}
    </p>}
  </CollapsibleCard>;
}
