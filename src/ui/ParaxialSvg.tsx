/**
 * 近轴镜组的两张交互 SVG 视图：
 * - ParaxialFocusSvg：聚焦图——光轴、透镜符号（无限通光/有限口径）、光阑缺口、终屏、
 *   每条光线的折线（被挡线只画到截光点并打红 ✕，绝不画到焦点）；点击光线选择；
 * - ParaxialApertureSvg：口径剖视——每个真实口径一个面板，画出 |y|≤r 通光带、
 *   不透光区与各线到达高度点（通过/被挡着色），点击点选择对应光线。
 * 坐标映射与导出 SVG 共用引擎 makePxMapper / focusBounds，保证屏幕与导出一致。
 */
import { useMemo } from 'react';
import {
  focusBounds,
  makePxMapper,
  rayPathPoints,
  type PxEvaluationOk,
  type PxElement,
  type PxRayTrace,
} from '../engine/paraxial';
import { pxRayColor } from '../engine/paraxialExport';
import { fmtPx } from './format';

const FW = 1160;
const FH = 560;

interface ViewProps {
  ev: PxEvaluationOk;
  selectedRayIndex: number | null;
  onSelectRay: (index: number | null) => void;
}

function niceTicks(min: number, max: number, count: number): number[] {
  const span = max - min;
  if (!(span > 0)) return [min];
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
  const start = Math.ceil(min / step) * step;
  const out: number[] = [];
  for (let v = start; v <= max + step * 1e-6; v += step) out.push(Math.round(v * 1e9) / 1e9);
  return out;
}

export function ParaxialFocusSvg({ ev, selectedRayIndex, onSelectRay }: ViewProps) {
  const bounds = useMemo(() => focusBounds(ev), [ev]);
  const m = useMemo(
    () => makePxMapper(bounds, FW, FH, { l: 72, r: 36, t: 50, b: 46 }),
    [bounds],
  );
  const xTicks = useMemo(() => niceTicks(bounds.xMin, bounds.xMax, 8), [bounds.xMin, bounds.xMax]);
  const yTicks = useMemo(() => niceTicks(bounds.yMin, bounds.yMax, 6), [bounds.yMin, bounds.yMax]);
  const axisY = m.Y(0);

  return (
    <svg
      className="px-svg"
      viewBox={`0 0 ${FW} ${FH}`}
      preserveAspectRatio="xMidYMid meet"
      onClick={() => onSelectRay(null)}
      role="img"
      aria-label="近轴镜组聚焦图"
    >
      <defs>
        <pattern id="px-grid" width="40" height="40" patternUnits="userSpaceOnUse">
          <path d="M 40 0 L 0 0 0 40" fill="none" stroke="#16233f" strokeWidth="1" />
        </pattern>
      </defs>

      <rect x={m.padL} y={m.padT} width={FW - m.padL - m.padR} height={FH - m.padT - m.padB}
        fill="#0a1326" stroke="#24344f" strokeWidth="1.5" rx="8" />
      <rect x={m.padL} y={m.padT} width={FW - m.padL - m.padR} height={FH - m.padT - m.padB}
        fill="url(#px-grid)" rx="8" />

      {/* 刻度 */}
      {xTicks.map((t) => (
        <g key={`xt${t}`}>
          <line x1={m.X(t)} y1={FH - m.padB} x2={m.X(t)} y2={FH - m.padB + 5} stroke="#475569" />
          <text x={m.X(t)} y={FH - m.padB + 20} fill="#7d8aa5" fontSize="11" textAnchor="middle">{fmtPx(t, 2)}</text>
        </g>
      ))}
      {yTicks.map((t) => (
        <g key={`yt${t}`}>
          <line x1={m.padL - 5} y1={m.Y(t)} x2={m.padL} y2={m.Y(t)} stroke="#475569" />
          <text x={m.padL - 8} y={m.Y(t) + 4} fill="#7d8aa5" fontSize="11" textAnchor="end">{fmtPx(t, 2)}</text>
        </g>
      ))}

      {/* 光轴 */}
      <line x1={m.X(bounds.xMin)} y1={axisY} x2={m.X(bounds.xMax)} y2={axisY}
        stroke="#475569" strokeWidth="1.5" strokeDasharray="6 5" />
      <text x={m.X(bounds.xMax)} y={axisY - 8} fill="#94a3b8" fontSize="12" textAnchor="end">光轴 y=0 → x</text>

      {/* 终屏 */}
      <line x1={m.X(ev.group.screenX)} y1={m.Y(bounds.yMax)} x2={m.X(ev.group.screenX)} y2={m.Y(bounds.yMin)}
        stroke="#a78bfa" strokeWidth="5" strokeDasharray="12 7" strokeLinecap="round" />
      <text x={m.X(ev.group.screenX) + 6} y={m.Y(bounds.yMax) + 16} fill="#c4b5fd" fontSize="13">
        终屏 x={fmtPx(ev.group.screenX, 2)}
      </text>

      {/* 元件 */}
      {ev.group.elements.map((e) => (
        <ElementGlyph key={e.id} e={e} m={m} boundsYMax={bounds.yMax} boundsYMin={bounds.yMin} />
      ))}

      {/* 光线 */}
      {ev.traces.map((t, i) => {
        const color = pxRayColor(i);
        const selected = selectedRayIndex === i;
        const dim = selectedRayIndex !== null && !selected;
        const pts = rayPathPoints(t).map((p) => `${m.X(p.x).toFixed(1)},${m.Y(p.y).toFixed(1)}`).join(' ');
        const inp = t.timeline[0];
        return (
          <g key={t.ray.id} className="px-ray-group" opacity={dim ? 0.2 : 1}>
            {/* 加宽透明命中区 */}
            <polyline points={pts} fill="none" stroke="transparent" strokeWidth="14"
              className="px-ray-hit"
              onClick={(e) => { e.stopPropagation(); onSelectRay(i); }}>
              <title>{`#${i + 1} ${t.ray.label}：${t.status === 'screen' ? `到屏 y=${fmtPx(t.screen?.y)} θ=${fmtPx(t.screen?.theta)}` : `在「${t.block?.label}」被挡 y=${fmtPx(t.block?.y)}`}`}</title>
            </polyline>
            <polyline points={pts} fill="none" stroke={color}
              strokeWidth={selected ? 3.6 : 1.9} strokeLinejoin="round" strokeLinecap="round"
              pointerEvents="none" />
            <circle cx={m.X(inp.x)} cy={m.Y(inp.y)} r={selected ? 5.5 : 3.6} fill={color} pointerEvents="none" />
            {t.block && (
              <g pointerEvents="none">
                <circle cx={m.X(t.block.x)} cy={m.Y(t.block.y)} r="8" fill="#ef4444" stroke="#fee2e2" strokeWidth="2" />
                <line x1={m.X(t.block.x) - 4.5} y1={m.Y(t.block.y) - 4.5} x2={m.X(t.block.x) + 4.5} y2={m.Y(t.block.y) + 4.5} stroke="#fff" strokeWidth="2" />
                <line x1={m.X(t.block.x) + 4.5} y1={m.Y(t.block.y) - 4.5} x2={m.X(t.block.x) - 4.5} y2={m.Y(t.block.y) + 4.5} stroke="#fff" strokeWidth="2" />
                <text x={m.X(t.block.x) + 13} y={m.Y(t.block.y) - 10} fill="#fca5a5" fontSize="12.5" fontWeight="700">
                  截光 y={fmtPx(t.block.y, 3)}
                </text>
              </g>
            )}
            {t.screen && (
              <circle cx={m.X(t.screen.x)} cy={m.Y(t.screen.y)} r={selected ? 6 : 4.5}
                fill={color} stroke="#0b1220" strokeWidth="1.5" pointerEvents="none" />
            )}
          </g>
        );
      })}
    </svg>
  );
}

function ElementGlyph({ e, m, boundsYMax, boundsYMin }: {
  e: PxElement;
  m: ReturnType<typeof makePxMapper>;
  boundsYMax: number;
  boundsYMin: number;
}) {
  const x = m.X(e.x);
  if (e.kind === 'lens') {
    const hData = e.r !== null ? e.r : Math.max(Math.abs(boundsYMin), Math.abs(boundsYMax)) * 0.92;
    const yTop = m.Y(hData);
    const yBot = m.Y(-hData);
    return (
      <g pointerEvents="none">
        <path
          d={`M ${x} ${yTop} Q ${x + 12} ${(yTop + yBot) / 2} ${x} ${yBot} Q ${x - 12} ${(yTop + yBot) / 2} ${x} ${yTop} Z`}
          fill="rgba(56,189,248,0.12)" stroke="#38bdf8" strokeWidth="2.5"
        />
        {e.r !== null && (
          <>
            <line x1={x - 8} y1={m.Y(e.r)} x2={x + 8} y2={m.Y(e.r)} stroke="#7dd3fc" strokeWidth="2" />
            <line x1={x - 8} y1={m.Y(-e.r)} x2={x + 8} y2={m.Y(-e.r)} stroke="#7dd3fc" strokeWidth="2" />
          </>
        )}
        <text x={x} y={yTop - 8} fill="#7dd3fc" fontSize="12.5" textAnchor="middle">
          {e.label} f={fmtPx(e.f, 2)}{e.r === null ? ' · ∞通光' : ` · r=${fmtPx(e.r, 2)}`}
        </text>
      </g>
    );
  }
  const r = e.r ?? 0;
  return (
    <g pointerEvents="none">
      <line x1={x} y1={m.Y(boundsYMax)} x2={x} y2={m.Y(r)} stroke="#f59e0b" strokeWidth="8" />
      <line x1={x} y1={m.Y(-r)} x2={x} y2={m.Y(boundsYMin)} stroke="#f59e0b" strokeWidth="8" />
      <line x1={x - 10} y1={m.Y(r)} x2={x + 10} y2={m.Y(r)} stroke="#fde68a" strokeWidth="2" />
      <line x1={x - 10} y1={m.Y(-r)} x2={x + 10} y2={m.Y(-r)} stroke="#fde68a" strokeWidth="2" />
      <text x={x} y={m.Y(boundsYMax) + 18} fill="#fcd34d" fontSize="12.5" textAnchor="middle">{e.label}</text>
    </g>
  );
}

// ---------------- 口径剖视 ----------------

const AW = 1160;
const PANEL_H = 210;
const PANEL_GAP = 16;
const AP_TOP = 86;

export function ParaxialApertureSvg({ ev, selectedRayIndex, onSelectRay }: ViewProps) {
  const apertures = useMemo(
    () => ev.group.elements.filter((e): e is PxElement & { r: number } => e.r !== null),
    [ev.group.elements],
  );
  const H = apertures.length === 0 ? 200 : AP_TOP + apertures.length * (PANEL_H + PANEL_GAP) + 24;

  if (apertures.length === 0) {
    return (
      <svg className="px-svg" viewBox={`0 0 ${AW} 200`} onClick={() => onSelectRay(null)} role="img" aria-label="口径剖视">
        <text x={40} y={110} fill="#94a3b8" fontSize="16">当前镜组没有有限口径元件（透镜均为无限通光），无口径剖视可画。</text>
      </svg>
    );
  }

  return (
    <svg className="px-svg" viewBox={`0 0 ${AW} ${H}`} preserveAspectRatio="xMidYMid meet"
      onClick={() => onSelectRay(null)} role="img" aria-label="口径剖视图">
      <text x={24} y={34} fill="#f1f5f9" fontSize="19" fontWeight="700">口径剖视：每个真实小孔平面的到达高度分布</text>
      <text x={24} y={58} fill="#fbbf24" fontSize="13">绿带为通光区 |y| ≤ r（相等允许）；红点为被挡光线；复合求值在每个真实口径处逐一访问</text>

      {apertures.map((e, k) => {
        const y0 = AP_TOP + k * (PANEL_H + PANEL_GAP);
        const cx0 = 120;
        const cx1 = AW - 70;
        const cy = y0 + 118;
        const arrivals = ev.traces
          .map((t, i) => ({ t, i, event: t.events.find((ev2) => ev2.elementId === e.id) ?? null }))
          .filter((a): a is { t: PxRayTrace; i: number; event: NonNullable<(typeof a)['event']> } => a.event !== null);
        const missing = ev.traces.length - arrivals.length;
        let scaleData = e.r * 1.35;
        for (const a of arrivals) scaleData = Math.max(scaleData, Math.abs(a.event.arrival.y) * 1.18);
        const X1d = (y: number) => cx0 + ((y + scaleData) / (2 * scaleData)) * (cx1 - cx0);
        const sorted = arrivals.slice().sort((a, b) => a.event.arrival.y - b.event.arrival.y);
        return (
          <g key={e.id}>
            <rect x="24" y={y0} width={AW - 48} height={PANEL_H} rx="12" fill="#111c33" stroke="#24344f" strokeWidth="1.5" />
            <text x="44" y={y0 + 30} fill="#e2e8f0" fontSize="15" fontWeight="700">
              {k + 1}. {e.label}（x={fmtPx(e.x, 2)}，r={fmtPx(e.r, 3)}）
            </text>

            <rect x={X1d(-scaleData)} y={cy - 30} width={X1d(-e.r) - X1d(-scaleData)} height="60"
              fill="rgba(245,158,11,0.12)" stroke="#b45309" strokeWidth="1" />
            <rect x={X1d(e.r)} y={cy - 30} width={X1d(scaleData) - X1d(e.r)} height="60"
              fill="rgba(245,158,11,0.12)" stroke="#b45309" strokeWidth="1" />
            <rect x={X1d(-e.r)} y={cy - 30} width={X1d(e.r) - X1d(-e.r)} height="60"
              fill="rgba(52,211,153,0.16)" stroke="#34d399" strokeWidth="2" />
            <line x1={X1d(-scaleData)} y1={cy} x2={X1d(scaleData)} y2={cy} stroke="#475569" strokeWidth="1.5" />
            {[-e.r, 0, e.r].map((yv) => (
              <g key={yv}>
                <line x1={X1d(yv)} y1={cy - 6} x2={X1d(yv)} y2={cy + 6} stroke="#cbd5e1" strokeWidth="1.5" />
                <text x={X1d(yv)} y={cy + 24} fill="#94a3b8" fontSize="12" textAnchor="middle">y={fmtPx(yv, 3)}</text>
              </g>
            ))}
            <text x={(X1d(-e.r) + X1d(e.r)) / 2} y={cy - 38} fill="#6ee7b7" fontSize="12.5" textAnchor="middle">
              通光带 |y| ≤ r（相等允许）
            </text>

            {sorted.map((a, j) => {
              const yv = a.event.arrival.y;
              const passed = a.event.aperture?.passed ?? Math.abs(yv) <= e.r;
              const color = passed ? pxRayColor(a.i) : '#ef4444';
              const px = X1d(yv);
              const selected = selectedRayIndex === a.i;
              return (
                <g key={a.t.ray.id} className="px-ray-group" opacity={selectedRayIndex !== null && !selected ? 0.35 : 1}>
                  <circle cx={px} cy={cy} r={selected ? 9 : 6.5} fill={color} stroke="#0b1220" strokeWidth="1.5"
                    className="px-ray-hit"
                    onClick={(ev3) => { ev3.stopPropagation(); onSelectRay(a.i); }}>
                    <title>{`#${a.i + 1} ${a.t.ray.label}：到达 y=${fmtPx(yv, 5)}，${passed ? '通过' : '被挡'}`}</title>
                  </circle>
                  {!passed && <text x={px} y={cy + 4} fill="#fff" fontSize="11" textAnchor="middle" fontWeight="700" pointerEvents="none">✕</text>}
                  <text x={px} y={cy + (j % 2 === 0 ? -46 : 48)} fill={passed ? '#cbd5e1' : '#fca5a5'}
                    fontSize="11" textAnchor="middle" pointerEvents="none">
                    #{a.i + 1} {a.t.ray.label.slice(0, 16)} y={fmtPx(yv, 3)}{passed ? '' : ' 挡'}
                  </text>
                </g>
              );
            })}

            {missing > 0 && (
              <text x="44" y={y0 + PANEL_H - 12} fill="#fbbf24" fontSize="12">
                另有 {missing} 条光线已在更早的口径处被挡，未到达本剖视面（未跳过任何中间光阑）。
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
