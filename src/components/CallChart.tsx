import { CallDay } from "../engine/call";

interface Props {
  path: number[];
  strike: number;
  leadDays: number;
  noticeDay: number; // 1-indexed
  currentDay: number; // 1-indexed; 0 = none
  days: CallDay[];
  exercised: boolean;
}

const W = 900;
const H = 420;
const PAD = { l: 52, r: 20, t: 22, b: 34 };

export function CallChart({ path, strike, leadDays, noticeDay, currentDay, days, exercised }: Props) {
  const n = path.length;
  const innerW = W - PAD.l - PAD.r;
  const innerH = H - PAD.t - PAD.b;

  const allVals = [...path, strike];
  const yMin = Math.min(...allVals) - 0.15;
  const yMax = Math.max(...allVals) + 0.15;

  const x = (i: number) => PAD.l + (n <= 1 ? 0 : (i / (n - 1)) * innerW);
  const y = (v: number) => PAD.t + innerH - ((v - yMin) / (yMax - yMin)) * innerH;

  const visible = currentDay > 0 ? currentDay : n;

  const indexLine = path
    .slice(0, visible)
    .map((v, i) => `${i === 0 ? "M" : "L"} ${x(i).toFixed(1)} ${y(v).toFixed(1)}`)
    .join(" ");

  const yTicks: number[] = [];
  const step = (yMax - yMin) / 5;
  for (let i = 0; i <= 5; i++) yTicks.push(yMin + i * step);

  const cur = currentDay > 0 ? currentDay - 1 : -1;
  const winX0 = x(leadDays); // first window day is index leadDays (day leadDays+1)
  const noticeX = x(noticeDay - 1);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label="Index vs. capacity-call strike">
      {/* delivery window shading */}
      <rect x={winX0} y={PAD.t} width={PAD.l + innerW - winX0} height={innerH} fill="#eef4ff" />
      <text x={winX0 + 8} y={PAD.t + 16} fontSize={11} fill="#1f6feb" fontWeight={600}>
        delivery window
      </text>

      {/* y grid + labels */}
      {yTicks.map((v, i) => (
        <g key={i}>
          <line x1={PAD.l} y1={y(v)} x2={W - PAD.r} y2={y(v)} stroke="#eef0f3" strokeWidth={1} />
          <text x={PAD.l - 8} y={y(v) + 4} textAnchor="end" fontSize={11} fill="#8a94a3">
            ${v.toFixed(2)}
          </text>
        </g>
      ))}

      {/* strike line */}
      <line x1={PAD.l} y1={y(strike)} x2={W - PAD.r} y2={y(strike)} stroke="#0a7a4a" strokeWidth={1.5} strokeDasharray="6 4" />
      <text x={W - PAD.r} y={y(strike) - 5} textAnchor="end" fontSize={11} fill="#0a7a4a" fontWeight={600}>
        strike ${strike.toFixed(2)}
      </text>

      {/* exercise-notice marker */}
      <line x1={noticeX} y1={PAD.t} x2={noticeX} y2={PAD.t + innerH} stroke="#c2410c" strokeWidth={1.2} strokeDasharray="4 4" opacity={0.7} />
      <text x={noticeX} y={PAD.t + innerH + 16} textAnchor="middle" fontSize={10.5} fill="#c2410c" fontWeight={600}>
        exercise notice
      </text>

      {/* savings shading between index and strike inside the window, when exercised */}
      {exercised &&
        days.slice(0, visible).map((d, i) =>
          d.phase === "window" && d.savings > 0 ? (
            <line key={i} x1={x(i)} y1={y(d.index)} x2={x(i)} y2={y(strike)} stroke="#0a7a4a" strokeWidth={2.4} opacity={0.28} />
          ) : null
        )}

      {/* index line */}
      <path d={indexLine} fill="none" stroke="#1f6feb" strokeWidth={2.2} />

      {/* window-day markers: paid strike (green) or bought spot (grey) */}
      {days.slice(0, visible).map((d, i) =>
        d.phase === "window" && d.buyerPaid > 0 ? (
          <circle key={i} cx={x(i)} cy={y(d.index)} r={3} fill={exercised ? "#0a7a4a" : "#8a94a3"} />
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
      <text x={PAD.l} y={H - 10} fontSize={11} fill="#8a94a3">trade date</text>
      <text x={W - PAD.r} y={H - 10} textAnchor="end" fontSize={11} fill="#8a94a3">day {n}</text>
    </svg>
  );
}
