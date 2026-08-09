import { DaySettlement } from "../engine/protocol";

interface Props {
  path: number[];
  floor: number;
  cap: number;
  band: number;
  currentDay: number; // 1-indexed; 0 = none
  settlements: DaySettlement[];
}

const W = 900;
const H = 420;
const PAD = { l: 52, r: 20, t: 22, b: 34 };

export function IndexChart({ path, floor, cap, band, currentDay, settlements }: Props) {
  const n = path.length;
  const innerW = W - PAD.l - PAD.r;
  const innerH = H - PAD.t - PAD.b;

  const allVals = [...path, floor - band, cap + band];
  const yMin = Math.min(...allVals) - 0.1;
  const yMax = Math.max(...allVals) + 0.1;

  const x = (i: number) => PAD.l + (n <= 1 ? 0 : (i / (n - 1)) * innerW);
  const y = (v: number) => PAD.t + innerH - ((v - yMin) / (yMax - yMin)) * innerH;

  const visible = currentDay > 0 ? currentDay : n;

  const indexLine = path
    .slice(0, visible)
    .map((v, i) => `${i === 0 ? "M" : "L"} ${x(i).toFixed(1)} ${y(v).toFixed(1)}`)
    .join(" ");

  const effLine = settlements
    .slice(0, visible)
    .map((d, i) => `${i === 0 ? "M" : "L"} ${x(i).toFixed(1)} ${y(d.providerEffectiveRate).toFixed(1)}`)
    .join(" ");

  const yTicks: number[] = [];
  const step = (yMax - yMin) / 5;
  for (let i = 0; i <= 5; i++) yTicks.push(yMin + i * step);

  const cur = currentDay > 0 ? currentDay - 1 : -1;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label="Index vs. collar band">
      {/* band shading */}
      <rect x={PAD.l} y={y(cap)} width={innerW} height={y(floor) - y(cap)} fill="#eef4ff" />
      {/* band-limit shading (lighter) */}
      <rect x={PAD.l} y={y(cap + band)} width={innerW} height={y(cap) - y(cap + band)} fill="#fff5ee" />
      <rect x={PAD.l} y={y(floor)} width={innerW} height={y(floor - band) - y(floor)} fill="#eefaf3" />

      {/* y grid + labels */}
      {yTicks.map((v, i) => (
        <g key={i}>
          <line x1={PAD.l} y1={y(v)} x2={W - PAD.r} y2={y(v)} stroke="#eef0f3" strokeWidth={1} />
          <text x={PAD.l - 8} y={y(v) + 4} textAnchor="end" fontSize={11} fill="#8a94a3">
            ${v.toFixed(2)}
          </text>
        </g>
      ))}

      {/* floor / cap lines */}
      <line x1={PAD.l} y1={y(cap)} x2={W - PAD.r} y2={y(cap)} stroke="#c2410c" strokeWidth={1.5} strokeDasharray="6 4" />
      <line x1={PAD.l} y1={y(floor)} x2={W - PAD.r} y2={y(floor)} stroke="#0a7a4a" strokeWidth={1.5} strokeDasharray="6 4" />
      <text x={W - PAD.r} y={y(cap) - 5} textAnchor="end" fontSize={11} fill="#c2410c" fontWeight={600}>
        cap ${cap.toFixed(2)}
      </text>
      <text x={W - PAD.r} y={y(floor) + 14} textAnchor="end" fontSize={11} fill="#0a7a4a" fontWeight={600}>
        floor ${floor.toFixed(2)}
      </text>

      {/* effective (hedged) rate line */}
      <path d={effLine} fill="none" stroke="#12161c" strokeWidth={2.4} />
      {/* index line */}
      <path d={indexLine} fill="none" stroke="#1f6feb" strokeWidth={2.2} />

      {/* settlement markers */}
      {settlements.slice(0, visible).map((d, i) =>
        d.direction !== "none" ? (
          <circle
            key={i}
            cx={x(i)}
            cy={y(d.index)}
            r={3.2}
            fill={d.direction === "toProvider" ? "#0a7a4a" : "#c2410c"}
          />
        ) : null
      )}

      {/* current-day marker */}
      {cur >= 0 && (
        <g>
          <line x1={x(cur)} y1={PAD.t} x2={x(cur)} y2={PAD.t + innerH} stroke="#1f6feb" strokeWidth={1} strokeDasharray="3 3" opacity={0.5} />
          <circle cx={x(cur)} cy={y(path[cur])} r={5} fill="#1f6feb" stroke="#fff" strokeWidth={2} />
        </g>
      )}

      {/* x labels */}
      <text x={PAD.l} y={H - 10} fontSize={11} fill="#8a94a3">day 1</text>
      <text x={W - PAD.r} y={H - 10} textAnchor="end" fontSize={11} fill="#8a94a3">day {n}</text>
    </svg>
  );
}
