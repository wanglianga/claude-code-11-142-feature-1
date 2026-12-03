/**
 * 近轴镜组的 JSON 导入导出与独立 SVG 生成。
 *
 * - JSON 包必须包含同一镜序的元件表、同一入射束以及导出时刻的逐线状态；
 * - 导入方只解析并校验元件/入射束，**再次求值**得到新结果，绝不加载 JSON 里的旧光线坐标；
 * - SVG 为可独立打开的矢量图：聚焦图（光路折线 + 透镜/光阑/终屏 + 截光标记）
 *   与口径剖视（每个真实口径平面的 |y|≤r 通光带与各线到达高度）。
 */
import type { PxBeam, PxElement, PxGroup, PxEvaluationOk, PxRayTrace } from './paraxial';
import { focusBounds, makePxMapper, validateParaxial } from './paraxial';

export const PARAXIAL_FORMAT = 'paraxial-lens-group-lab';
export const PARAXIAL_EXPORT_VERSION = 1 as const;

/** 多光线配色（结果表、聚焦图、SVG 共用） */
export const PX_RAY_COLORS = [
  '#60a5fa',
  '#34d399',
  '#f472b6',
  '#fbbf24',
  '#a78bfa',
  '#fb923c',
  '#22d3ee',
  '#f87171',
  '#a3e635',
  '#e879f9',
  '#2dd4bf',
  '#facc15',
];

export function pxRayColor(index: number): string {
  return PX_RAY_COLORS[index % PX_RAY_COLORS.length];
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;',
  );
}

export interface ParaxialBundleResultDto {
  blockedCount: number;
  reachedCount: number;
  traces: PxRayTrace[];
}

export interface ParaxialBundle {
  format: typeof PARAXIAL_FORMAT;
  exportVersion: typeof PARAXIAL_EXPORT_VERSION;
  exportedAt: number;
  group: PxGroup;
  beam: PxBeam;
  /** 导出时的逐线状态快照（仅作存档/核对；导入后重新求值，不直接采用） */
  result: ParaxialBundleResultDto | null;
}

export function buildParaxialBundle(
  group: PxGroup,
  beam: PxBeam,
  evaluation: PxEvaluationOk | null,
  now: number,
): ParaxialBundle {
  return {
    format: PARAXIAL_FORMAT,
    exportVersion: PARAXIAL_EXPORT_VERSION,
    exportedAt: now,
    group: structuredClone(group),
    beam: structuredClone(beam),
    result: evaluation
      ? {
          blockedCount: evaluation.stats.blockedCount,
          reachedCount: evaluation.stats.reachedCount,
          traces: structuredClone(evaluation.traces),
        }
      : null,
  };
}

/** 解析并校验近轴 JSON；只接受本格式，且元件/光束必须通过模型校验。 */
export function parseParaxialBundle(text: string): ParaxialBundle {
  const data = JSON.parse(text) as ParaxialBundle;
  if (data.format !== PARAXIAL_FORMAT || data.exportVersion !== PARAXIAL_EXPORT_VERSION) {
    throw new Error('不是近轴镜组 JSON（格式标识或版本不支持）');
  }
  if (!data.group || !Array.isArray(data.group.elements) || !data.beam || !Array.isArray(data.beam.rays)) {
    throw new Error('JSON 缺少镜组元件表或入射束');
  }
  const v = validateParaxial(data.group, data.beam);
  if (!v.ok) throw new Error(`导入镜组不合法：${v.errors.join('；')}`);
  return data;
}

// ---------------- 聚焦图 SVG（导出） ----------------

function svgHeader(width: number, height: number, title: string, subtitle: string): string[] {
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="sans-serif">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="#0b1220"/>`,
    `<text x="24" y="34" fill="#f1f5f9" font-size="20" font-weight="700">${esc(title)}</text>`,
    `<text x="24" y="58" fill="#fbbf24" font-size="13">${esc(subtitle)}</text>`,
  ];
}

export function buildParaxialFocusSvg(ev: PxEvaluationOk, selectedRayIndex: number | null = null): string {
  const W = 1160;
  const PLOT_H = 540;
  const footerLines: string[] = [];
  const trace = ev.traces;
  footerLines.push(
    `模型声明：近轴 (y,θ) 线性 ABCD 教学模型（θ≈dy/dx 小角近似），与大角度 Snell 精确几何追迹相互独立，结果不得冒充大角度追迹。`,
  );
  footerLines.push(
    `矩阵约定：状态为列向量 (y,θ)ᵀ，串联总矩阵 M=Mₙ…M₁，矩阵从右向左作用；P(d)=[1 d;0 1]，L(f)=[1 0;-1/f 1]。`,
  );
  footerLines.push(
    `代价：元件 ${ev.stats.elementCount}（透镜 ${ev.stats.lensCount}，有限口径 ${ev.stats.finiteApertureCount}）· 光线 ${ev.stats.rayCount} · ` +
      `矩阵准备 ${ev.stats.prep.composes} 次复合 / ${ev.stats.prep.elementaryMatrices} 个基本矩阵（${ev.stats.prep.prepMs.toFixed(2)} ms）· ` +
      `逐线矩阵乘加 ${ev.stats.totalOps.matrixApplies} 次（乘 ${ev.stats.totalOps.multiplications} / 加 ${ev.stats.totalOps.additions}）· ` +
      `口径访问 ${ev.stats.totalOps.apertureAccesses} 次 · 求值 ${ev.stats.evalMs.toFixed(2)} ms · ` +
      `到屏 ${ev.stats.reachedCount} / 被挡 ${ev.stats.blockedCount}` +
      (ev.referenceCheck ? ` · 对逐元件参考最大偏差 ${ev.referenceCheck.maxAbs.toExponential(2)}（≤1e-8）` : ''),
  );
  trace.forEach((t, i) => {
    const inp = t.ray;
    if (t.status === 'screen' && t.screen) {
      footerLines.push(
        `#${i + 1} ${inp.label}：到终屏 x=${t.screen.x}，落点 y=${t.screen.y.toFixed(6)}，出射斜率 θ=${t.screen.theta.toFixed(6)}`,
      );
    } else if (t.block) {
      footerLines.push(
        `#${i + 1} ${inp.label}：在「${t.block.label}」(x=${t.block.x}) 被挡，入射高度 y=${t.block.y.toFixed(6)} > r=${t.block.r}；未到达终屏`,
      );
    }
  });
  const H = PLOT_H + 24 + footerLines.length * 19 + 24;
  const lines = svgHeader(W, H, ev.group.name, '近轴镜组聚焦图 · 平行光收拢位置与中途截光（SVG 导出）');

  const bounds = focusBounds(ev);
  const m = makePxMapper(bounds, W, PLOT_H, { l: 64, r: 30, t: 78, b: 30 });

  // 网格 + 光轴
  lines.push(`<rect x="${m.padL}" y="${m.padT}" width="${W - m.padL - m.padR}" height="${PLOT_H - m.padT - m.padB}" fill="#0a1326" stroke="#24344f" stroke-width="1"/>`);
  const y0 = m.Y(0);
  lines.push(`<line x1="${m.X(m.xMin)}" y1="${y0}" x2="${m.X(m.xMax)}" y2="${y0}" stroke="#475569" stroke-width="1.5" stroke-dasharray="6 5"/>`);
  lines.push(`<text x="${m.X(m.xMax) - 4}" y="${y0 - 8}" fill="#94a3b8" font-size="12" text-anchor="end">光轴 y=0 → x</text>`);

  // 终屏
  const sx = m.X(ev.group.screenX);
  lines.push(`<line x1="${sx}" y1="${m.Y(bounds.yMax)}" x2="${sx}" y2="${m.Y(bounds.yMin)}" stroke="#a78bfa" stroke-width="5" stroke-dasharray="12 7" stroke-linecap="round"/>`);
  lines.push(`<text x="${sx + 6}" y="${m.Y(bounds.yMax) + 16}" fill="#c4b5fd" font-size="13">终屏 x=${ev.group.screenX}</text>`);

  // 元件
  for (const e of ev.group.elements) {
    const x = m.X(e.x);
    if (e.kind === 'lens') {
      const hData = e.r !== null ? e.r : Math.max(Math.abs(bounds.yMin), Math.abs(bounds.yMax)) * 0.92;
      const yTop = m.Y(hData);
      const yBot = m.Y(-hData);
      lines.push(
        `<path d="M ${x} ${yTop} Q ${x + 12} ${(yTop + yBot) / 2} ${x} ${yBot} Q ${x - 12} ${(yTop + yBot) / 2} ${x} ${yTop} Z" ` +
          `fill="rgba(56,189,248,0.12)" stroke="#38bdf8" stroke-width="2.5"/>`,
      );
      if (e.r !== null) {
        lines.push(`<line x1="${x - 8}" y1="${m.Y(e.r)}" x2="${x + 8}" y2="${m.Y(e.r)}" stroke="#7dd3fc" stroke-width="2"/>`);
        lines.push(`<line x1="${x - 8}" y1="${m.Y(-e.r)}" x2="${x + 8}" y2="${m.Y(-e.r)}" stroke="#7dd3fc" stroke-width="2"/>`);
      }
      lines.push(
        `<text x="${x}" y="${yTop - 8}" fill="#7dd3fc" font-size="12.5" text-anchor="middle">${esc(e.label)}` +
          ` f=${e.f}${e.r === null ? ' · 无限通光' : ` · r=${e.r}`}</text>`,
      );
    } else {
      // 光阑：上下不透光板段 + 中间通光缺口 [-r, r]
      const r = e.r ?? 0;
      lines.push(
        `<line x1="${x}" y1="${m.Y(bounds.yMax)}" x2="${x}" y2="${m.Y(r)}" stroke="#f59e0b" stroke-width="8" stroke-linecap="butt"/>`,
        `<line x1="${x}" y1="${m.Y(-r)}" x2="${x}" y2="${m.Y(bounds.yMin)}" stroke="#f59e0b" stroke-width="8" stroke-linecap="butt"/>`,
        `<line x1="${x - 10}" y1="${m.Y(r)}" x2="${x + 10}" y2="${m.Y(r)}" stroke="#fde68a" stroke-width="2"/>`,
        `<line x1="${x - 10}" y1="${m.Y(-r)}" x2="${x + 10}" y2="${m.Y(-r)}" stroke="#fde68a" stroke-width="2"/>`,
        `<text x="${x}" y="${m.Y(bounds.yMax) + 18}" fill="#fcd34d" font-size="12.5" text-anchor="middle">${esc(e.label)}</text>`,
      );
    }
  }

  // 光线
  trace.forEach((t, i) => {
    const color = pxRayColor(i);
    const selected = selectedRayIndex === i;
    const dim = selectedRayIndex !== null && !selected;
    const pts = rayPathPointsSvg(t).map((p) => `${m.X(p.x).toFixed(1)},${m.Y(p.y).toFixed(1)}`).join(' ');
    lines.push(
      `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="${selected ? 3.4 : 1.9}" ` +
        `opacity="${dim ? 0.18 : 0.92}" stroke-linejoin="round" stroke-linecap="round"/>`,
    );
    const inp = t.timeline[0];
    lines.push(
      `<circle cx="${m.X(inp.x)}" cy="${m.Y(inp.y)}" r="${selected ? 5 : 3.4}" fill="${color}" opacity="${dim ? 0.25 : 1}"/>`,
    );
    if (t.block) {
      const bx = m.X(t.block.x);
      const by = m.Y(t.block.y);
      lines.push(
        `<circle cx="${bx}" cy="${by}" r="7" fill="#ef4444" stroke="#fee2e2" stroke-width="2"/>`,
        `<line x1="${bx - 4}" y1="${by - 4}" x2="${bx + 4}" y2="${by + 4}" stroke="#fff" stroke-width="2"/>`,
        `<line x1="${bx + 4}" y1="${by - 4}" x2="${bx - 4}" y2="${by + 4}" stroke="#fff" stroke-width="2"/>`,
        `<text x="${bx + 12}" y="${by - 8}" fill="#fca5a5" font-size="12" font-weight="700">截光 y=${t.block.y.toFixed(3)}</text>`,
      );
    } else if (t.screen) {
      lines.push(`<circle cx="${m.X(t.screen.x)}" cy="${m.Y(t.screen.y)}" r="4.5" fill="${color}" stroke="#0b1220" stroke-width="1.5"/>`);
    }
  });

  // 页脚结果表
  let fy = PLOT_H + 40;
  footerLines.forEach((line) => {
    lines.push(`<text x="24" y="${fy}" fill="#cbd5e1" font-size="12.5">${esc(line)}</text>`);
    fy += 19;
  });

  lines.push(`</svg>`);
  return lines.join('\n');
}

function rayPathPointsSvg(t: PxRayTrace): Array<{ x: number; y: number }> {
  const pts: Array<{ x: number; y: number }> = [{ x: t.timeline[0].x, y: t.timeline[0].y }];
  for (const ev of t.events) {
    pts.push({ x: ev.x, y: ev.arrival.y });
    if (ev.blocked) break;
  }
  if (t.screen) pts.push({ x: t.screen.x, y: t.screen.y });
  return pts;
}

// ---------------- 口径剖视 SVG（导出） ----------------

export function buildParaxialApertureSvg(ev: PxEvaluationOk): string {
  const W = 1160;
  const apertures = ev.group.elements.filter(
    (e): e is PxElement & { r: number } => e.r !== null,
  );
  const panelH = 200;
  const top = 96;
  const gap = 16;
  const H = apertures.length === 0 ? 220 : top + apertures.length * (panelH + gap) + 30;
  const lines = svgHeader(W, H, `${ev.group.name} · 口径剖视`, '每个真实口径平面：通光带 |y| ≤ r（相等允许）与各线到达高度；被挡线红色 ✕');

  if (apertures.length === 0) {
    lines.push(`<text x="40" y="140" fill="#94a3b8" font-size="16">当前镜组没有有限口径元件（透镜均为无限通光），无口径剖视可画。</text>`);
    lines.push(`</svg>`);
    return lines.join('\n');
  }

  apertures.forEach((e, k) => {
    const y0 = top + k * (panelH + gap);
    const cx0 = 110;
    const cx1 = W - 70;
    const cy = y0 + 112;

    // 到达本口径的光线事件（更早被挡的线没有该事件）
    const arrivals = ev.traces
      .map((t, i) => ({ t, i, ev: t.events.find((ev2) => ev2.elementId === e.id) ?? null }))
      .filter((a): a is { t: PxRayTrace; i: number; ev: NonNullable<(typeof a)['ev']> } => a.ev !== null);
    const missing = ev.traces.length - arrivals.length;
    let scaleData = e.r * 1.35;
    for (const a of arrivals) scaleData = Math.max(scaleData, Math.abs(a.ev.arrival.y) * 1.18);
    const X1d = (y: number): number => cx0 + ((y + scaleData) / (2 * scaleData)) * (cx1 - cx0);

    lines.push(`<rect x="24" y="${y0}" width="${W - 48}" height="${panelH}" rx="12" fill="#111c33" stroke="#24344f" stroke-width="1.5"/>`);
    lines.push(
      `<text x="44" y="${y0 + 30}" fill="#e2e8f0" font-size="15" font-weight="700">${k + 1}. ${esc(e.label)}` +
        `（x=${e.x}，r=${e.r}）</text>`,
    );

    // 不透光区 / 通光带
    lines.push(
      `<rect x="${X1d(-scaleData)}" y="${cy - 30}" width="${X1d(-e.r) - X1d(-scaleData)}" height="60" fill="rgba(245,158,11,0.12)" stroke="#b45309" stroke-width="1"/>`,
      `<rect x="${X1d(e.r)}" y="${cy - 30}" width="${X1d(scaleData) - X1d(e.r)}" height="60" fill="rgba(245,158,11,0.12)" stroke="#b45309" stroke-width="1"/>`,
      `<rect x="${X1d(-e.r)}" y="${cy - 30}" width="${X1d(e.r) - X1d(-e.r)}" height="60" fill="rgba(52,211,153,0.16)" stroke="#34d399" stroke-width="2"/>`,
    );
    lines.push(`<line x1="${X1d(-scaleData)}" y1="${cy}" x2="${X1d(scaleData)}" y2="${cy}" stroke="#475569" stroke-width="1.5"/>`);
    // 刻度
    [-e.r, 0, e.r].forEach((yv) => {
      lines.push(`<line x1="${X1d(yv)}" y1="${cy - 6}" x2="${X1d(yv)}" y2="${cy + 6}" stroke="#cbd5e1" stroke-width="1.5"/>`);
      lines.push(`<text x="${X1d(yv)}" y="${cy + 24}" fill="#94a3b8" font-size="12" text-anchor="middle">y=${yv}</text>`);
    });
    lines.push(`<text x="${(X1d(-e.r) + X1d(e.r)) / 2}" y="${cy - 38}" fill="#6ee7b7" font-size="12.5" text-anchor="middle">通光带 |y| ≤ r（相等允许）</text>`);

    // 各线到达高度点 + 标签（按高度排序，标签上下错开）
    const sorted = arrivals.slice().sort((a, b) => a.ev.arrival.y - b.ev.arrival.y);
    sorted.forEach((a, j) => {
      const yv = a.ev.arrival.y;
      const passed = a.ev.aperture?.passed ?? Math.abs(yv) <= e.r;
      const color = passed ? pxRayColor(a.i) : '#ef4444';
      const px = X1d(yv);
      lines.push(`<circle cx="${px}" cy="${cy}" r="6.5" fill="${color}" stroke="#0b1220" stroke-width="1.5"/>`);
      if (!passed) {
        lines.push(`<text x="${px}" y="${cy + 4}" fill="#fff" font-size="11" text-anchor="middle" font-weight="700">✕</text>`);
      }
      const labelDy = j % 2 === 0 ? -44 : 46;
      lines.push(
        `<text x="${px}" y="${cy + labelDy}" fill="${passed ? '#cbd5e1' : '#fca5a5'}" font-size="11" text-anchor="middle">` +
          `#${a.i + 1} ${esc(a.t.ray.label.slice(0, 18))} y=${yv.toFixed(3)}${passed ? '' : ' 挡'}</text>`,
      );
    });

    if (missing > 0) {
      lines.push(
        `<text x="44" y="${y0 + panelH - 12}" fill="#fbbf24" font-size="12">另有 ${missing} 条光线已在更早的口径处被挡，未到达本剖视面（复合求值未跳过任何中间光阑）。</text>`,
      );
    }
  });

  lines.push(`</svg>`);
  return lines.join('\n');
}
