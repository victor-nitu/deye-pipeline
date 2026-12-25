import { RefreshCw } from "lucide-react";
import { templates } from "./flow-templates";
import { readings } from "./flow-templates/readings";
import { CollapsibleCard } from "./collapsible-card";
import { format } from "./dates";
import { useLocale } from "./locale";

export function EnergyFlow({ templateId, capacity, flow, zone, source, open, onToggle,
  forecastKwh, producedKwh, loading = false, refreshing = false }) {
  const { locale, t } = useLocale();
  const Template = templates.find(item => item.id === templateId)?.Component ?? templates[0].Component;
  return <CollapsibleCard id="flow" title={<h2>{t(source === "dongle" ? "Energy flow · Dongle" : "Energy flow · Cloud")}</h2>}
    open={open} onToggle={onToggle} className="order-1 sm:order-2">
    <div className="flex items-center justify-end gap-2 pb-2">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <RefreshCw aria-hidden="true" className={`size-3 shrink-0 ${refreshing ? "animate-spin" : "invisible"}`} />
        <span role="status" aria-live="polite" className="sr-only">
          {refreshing ? t("Refreshing chart…") : ""}
        </span>
        {flow?.stamp && <p>{t("Measured {time}", {
          time: format(flow.stamp, zone, { dateStyle: "medium", timeStyle: "short" }, locale),
        })}</p>}
      </div>
    </div>
      {flow ? <Template {...readings(flow, capacity, locale, t)}
        forecastKwh={forecastKwh} producedKwh={producedKwh} /> : <p className="grid h-50 place-items-center text-sm text-muted-foreground">
        {t(loading ? "Loading chart…" : "No inverter flow readings available yet.")}
      </p>}
  </CollapsibleCard>;
}
