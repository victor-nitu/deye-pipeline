// Draw paths in the positive direction of the source measurement.
export function Wire({ d, value, color, width = 3 }) {
  const active = Number.isFinite(value) && Math.abs(value) >= 1;
  return <g opacity={active ? 1 : 0.26}>
    <path d={d} fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" />
    {active && <g key={d + Math.sign(value)}>
      <circle r={5} fill={color} stroke="var(--card)" strokeWidth="1.5" className="motion-reduce:hidden">
        <animateMotion path={d} dur="2.7s" repeatCount="indefinite" calcMode="linear"
          keyTimes="0;1" keyPoints={value < 0 ? "1;0" : "0;1"} />
      </circle>
      <g><animateMotion path={d} rotate={value < 0 ? "auto-reverse" : "auto"}
        keyPoints="0.5;0.5" keyTimes="0;1" calcMode="linear" dur="1s" fill="freeze" />
        <path d="M-5 -7L2 0L-5 7" fill="none" stroke={color} strokeWidth="3" strokeLinecap="round" />
      </g>
    </g>}
  </g>;
}
