import { ChevronDown } from "lucide-react";

export function CollapsibleCard({ id, title, open, onToggle, className = "", children }) {
  return <details open={open} onToggle={(event) => onToggle(id, event.currentTarget.open)}
    className={`group min-w-0 rounded-xl border bg-card px-4 py-2 text-card-foreground shadow-sm ${className}`}>
    <summary className="flex min-h-8 cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium [&::-webkit-details-marker]:hidden">
      <span className="min-w-0">{title}</span>
      <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
    </summary>
    <div className="min-w-0 border-t pt-3 pb-1">{children}</div>
  </details>;
}
