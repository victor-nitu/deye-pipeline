import { BatteryCharging, Cpu, House, Sun, UtilityPole } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

const icons = { solar: Sun, battery: BatteryCharging, grid: UtilityPole, home: House, gap: Cpu };

export function Display({ children, height = 420, smallHeight = 490, className }) {
  const ref = useRef(null);
  const [small, setSmall] = useState(false);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setSmall(entry.contentRect.width < 700));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return <div ref={ref} className={className}>
    <svg viewBox={small ? `0 0 400 ${smallHeight}` : `0 0 1000 ${height}`}
      className="mx-auto w-full tabular-nums" style={{ maxWidth: small ? 490 : 1100 }}>
      {children(small)}
    </svg>
  </div>;
}

export function Reading({ id, items, x, y, color, small, hideNote, muted = "var(--muted-foreground)" }) {
  const Icon = icons[id];
  const [title, value, note] = items[id];
  return <g transform={`translate(${x} ${y})`} fill="currentColor">
    <Icon x="0" y="-17" size={small ? 20 : 23} color={color} />
    <text x="30" fontSize={small ? 16 : 18} fontWeight="600">{title}</text>
    <text y={small ? 34 : 43} fontSize={small ? 26 : 34} fontWeight="650">{value}</text>
    {!hideNote && (small && id === "home" ? note.split(" · ").map((part, i) =>
      <text key={i} y={54 + i * 16} fontSize="14" fill={muted}>{part}</text>)
      : <text y={small ? 55 : 69} fontSize={small ? 14 : 15} fill={muted}>{note}</text>)}
  </g>;
}
