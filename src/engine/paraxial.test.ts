/**
 * 近轴镜组引擎测试：题面基准、口径截光、矩阵约定、两套求值 1e-8 一致性、
 * 负焦距 / 同位 / 零传播 / 恰贴口径 / 全挡 / 长镜组代价、校验、导出导入重算。
 */
import { describe, expect, it } from 'vitest';
import {
  PARAXIAL_TOL,
  aperturePasses,
  benchmarkMiddleLens,
  buildLongGroup,
  canonicalFocusPreset,
  canonicalStopPreset,
  edgeCasesPreset,
  evaluateParaxial,
  evaluateReference,
  flagshipStopPreset,
  matApply,
  matMul,
  matPropagation,
  matThinLens,
  preparePlan,
  rayPathPoints,
  validateParaxial,
  verifyComposedAgainstReference,
  type PxGroup,
  type PxBeam,
  type PxElement,
  type PxRayInput,
} from './paraxial';
import { buildParaxialBundle, buildParaxialApertureSvg, buildParaxialFocusSvg, parseParaxialBundle } from './paraxialExport';

function evalOk(g: PxGroup, b: PxBeam) {
  const ev = evaluateParaxial(g, b);
  if (!ev.ok) throw new Error(`求值失败：${ev.errors.join('；')}`);
  return ev;
}

/** 确定性 LCG，避免测试依赖 Math.random */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

describe('题面最小基准：f=10 薄镜 + 10 传播，(2,0) → (0,-0.2)', () => {
  it('参考公式逐元件给出终屏 (0,-0.2)', () => {
    const { group, beam } = canonicalFocusPreset();
    const traces = evaluateReference(group, beam);
    const t = traces[0];
    expect(t.status).toBe('screen');
    expect(t.screen).not.toBeNull();
    expect(t.screen!.y).toBeCloseTo(0, 12);
    expect(t.screen!.theta).toBeCloseTo(-0.2, 12);
    // 透镜后中间状态
    const lensEvent = t.events[0];
    expect(lensEvent.after!.y).toBeCloseTo(2, 12);
    expect(lensEvent.after!.theta).toBeCloseTo(-0.2, 12);
  });

  it('矩阵复合路径（P(10)·L(10)，从右向左作用）同样得到 (0,-0.2)', () => {
    const { group, beam } = canonicalFocusPreset();
    const plan = preparePlan(group, beam);
    const screenPlane = plan.planes[plan.planes.length - 1];
    // 总矩阵必须等于 P(10)·L(10)
    const expected = matMul(matPropagation(10), matThinLens(10));
    expect(screenPlane.arrivalM).toEqual(expected);
    const [y, theta] = matApply(screenPlane.arrivalM, 2, 0);
    expect(y).toBeCloseTo(0, 12);
    expect(theta).toBeCloseTo(-0.2, 12);
    // 采用求值入口结果一致
    const ev = evalOk(group, beam);
    expect(ev.traces[0].screen!.y).toBeCloseTo(0, 12);
    expect(ev.traces[0].screen!.theta).toBeCloseTo(-0.2, 12);
    expect(ev.referenceCheck!.withinTolerance).toBe(true);
    expect(ev.referenceCheck!.maxAbs).toBeLessThanOrEqual(PARAXIAL_TOL);
  });
});

describe('题面截光基准：镜后 5 单位 r=0.5 光阑，(2,0) 在 y=1 被挡', () => {
  it('该线在 x=5、y≈1 处被挡，不产生终屏落点', () => {
    const { group, beam } = canonicalStopPreset();
    const ev = evalOk(group, beam);
    const t = ev.traces[0];
    expect(t.status).toBe('blocked');
    expect(t.screen).toBeNull();
    expect(t.block).not.toBeNull();
    expect(t.block!.x).toBe(5);
    expect(t.block!.r).toBe(0.5);
    expect(t.block!.y).toBeCloseTo(1, 10);
    // 复合矩阵下恰好为 1（[[0.5,5],[-0.1,1]]·(2,0)）
    expect(Math.abs(t.block!.y - 1)).toBeLessThan(1e-12);
    // 只处理到光阑：透镜事件 + 被挡光阑事件
    expect(t.events).toHaveLength(2);
    expect(t.events[1].blocked).toBe(true);
    expect(t.events[1].aperture!.passed).toBe(false);
    expect(t.ops.apertureAccesses).toBe(1);
    expect(t.ops.elementVisits).toBe(2);
    // 折线顶点止于截光点，不画到焦点 (10,0)
    const pts = rayPathPoints(t);
    expect(pts[pts.length - 1]).toEqual({ x: 5, y: t.block!.y });
  });

  it('即使无阻挡轨迹会落在屏心 (10,0)，也不能用终屏在屏内反推全程通过', () => {
    const { group, beam } = canonicalStopPreset();
    // 去掉光阑后的对照：同一线确实收拢到 (10,0)
    const noStop: PxGroup = { ...group, elements: group.elements.filter((e) => e.kind === 'lens') };
    const free = evalOk(noStop, beam).traces[0];
    expect(free.screen!.y).toBeCloseTo(0, 10);
    expect(free.screen!.theta).toBeCloseTo(-0.2, 10);
    // 含光阑时结果必须是被挡——复合结构在真实口径处检查，而非看终屏
    const blocked = evalOk(group, beam).traces[0];
    expect(blocked.status).toBe('blocked');
    expect(blocked.block!.label).toContain('光阑');
  });

  it('旗舰稿中 y=±1 的平行光恰贴 r=0.5 口径通过，外层 ±1.5/±2 被挡，其余到焦点', () => {
    const { group, beam } = flagshipStopPreset();
    const ev = evalOk(group, beam);
    const byLabel = new Map(ev.traces.map((t) => [t.ray.label, t]));
    const y2 = byLabel.get('平行光 y=2')!;
    expect(y2.status).toBe('blocked');
    expect(y2.block!.y).toBeCloseTo(1, 10); // 题面：y=1 被挡（相对 r=0.5）
    const y1 = byLabel.get('平行光 y=1')!;
    expect(y1.status).toBe('screen'); // 恰贴口径：y@5=0.5，相等允许
    const ym1 = byLabel.get('平行光 y=-1')!;
    expect(ym1.status).toBe('screen');
    const y15 = byLabel.get('平行光 y=1.5')!;
    expect(y15.status).toBe('blocked');
    expect(y15.block!.y).toBeCloseTo(0.75, 8);
    const y0 = byLabel.get('平行光 y=0')!;
    expect(y0.status).toBe('screen');
    expect(y0.screen!.y).toBeCloseTo(0, 8); // 通过光阑的平行光全部收拢到焦点
    // 统计
    expect(ev.stats.blockedCount).toBe(4); // ±2、±1.5
    expect(ev.stats.reachedCount).toBe(5); // ±1、±0.5、0
  });
});

describe('口径判定与边界：相等允许、零传播、恰贴、全挡', () => {
  it('aperturePasses 实现 |y| ≤ r（相等允许）', () => {
    expect(aperturePasses(0.5, 0.5)).toBe(true);
    expect(aperturePasses(-0.5, 0.5)).toBe(true);
    expect(aperturePasses(0, 0.5)).toBe(true);
    expect(aperturePasses(0.5 + 1e-12, 0.5)).toBe(false);
    expect(aperturePasses(-0.5000000001, 0.5)).toBe(false);
  });

  it('零传播同位光阑：y=r 精确贴边通过，y 略大被挡', () => {
    const group: PxGroup = {
      id: 'g-edge',
      name: 'zero-d',
      screenX: 0,
      elements: [{ id: 'a0', kind: 'stop', label: '同位光阑 r=0.75', x: 0, f: null, r: 0.75 }],
    };
    const beam: PxBeam = {
      inputX: 0,
      rays: [
        { id: 'edge', label: '贴边', y: 0.75, theta: 0 },
        { id: 'over', label: '超出', y: 0.7501, theta: 0 },
      ],
    };
    const ev = evalOk(group, beam);
    expect(ev.traces[0].status).toBe('screen');
    expect(ev.traces[0].events[0].aperture!.passed).toBe(true);
    expect(ev.traces[0].events[0].aperture!.slack).toBeCloseTo(0, 12);
    expect(ev.traces[1].status).toBe('blocked');
    expect(ev.traces[1].block!.y).toBe(0.7501);
  });

  it('边界集合稿：负焦距发散、同位元件顺序、两处贴边、A0 全挡与 A1 中途挡', () => {
    const { group, beam } = edgeCasesPreset();
    const ev = evalOk(group, beam);
    expect(ev.ok).toBe(true);
    const ray = (id: string) => ev.traces[beam.rays.findIndex((r) => r.id === id)];

    // 负焦距 f=-20：(y=1,θ=0) → θ = 0 - 1/(-20) = +0.05（发散）
    const neg = ray('ray-neg');
    const lneg = neg.events[0];
    expect(lneg.elementId).toBe(group.elements[0].id);
    expect(lneg.after!.theta).toBeCloseTo(0.05, 12);

    // 同位 x=0 的 [发散镜, A0 r=2] 保存顺序：事件下标 0=镜、1=光阑
    const edgeA0 = ray('ray-edge-a0');
    expect(edgeA0.events[0].elementIndex).toBe(0);
    expect(edgeA0.events[1].elementIndex).toBe(1);
    expect(edgeA0.events[1].elementId).toBe(group.elements[1].id);
    expect(edgeA0.events[1].aperture!.passed).toBe(true); // y=2 恰等于 r=2
    expect(edgeA0.events[1].aperture!.slack).toBeCloseTo(0, 12);

    // y=1 光线在 A1(x=20,r=0.5) 处到达 y=0.5 贴边通过
    const edgeA1 = ray('ray-edge-a1');
    const a1Event = edgeA1.events.find((e) => e.elementId === group.elements[3].id)!;
    expect(a1Event.aperture!.passed).toBe(true);
    expect(Math.abs(a1Event.arrival.y - 0.5)).toBeLessThan(1e-9);
    expect(edgeA1.status).toBe('screen');

    // y=3 在 A0（x=0,r=2）即被全挡，后续 Lpos/A1 都不访问
    const block0 = ray('ray-block-a0');
    expect(block0.status).toBe('blocked');
    expect(block0.block!.elementId).toBe(group.elements[1].id);
    expect(block0.block!.y).toBe(3);
    expect(block0.events).toHaveLength(2);
    expect(block0.ops.apertureAccesses).toBe(1);

    // y=1.5 通过 A0，在 A1 处 y=0.75 > 0.5 中途挡
    const block1 = ray('ray-block-a1');
    expect(block1.status).toBe('blocked');
    expect(block1.block!.elementId).toBe(group.elements[3].id);
    expect(block1.block!.x).toBe(20);
    expect(block1.block!.y).toBeCloseTo(0.75, 8);
    expect(block1.ops.apertureAccesses).toBe(2);

    // 带初斜率光线 (y=0,θ=0.05)：负镜处 y=0 不改斜率；到 Lpos@10 时 y=0.5，
    // f=10 正好把斜率 collimate 为 θ=0.05-0.5/10=0；A1 处 y=0.5 贴边通过，终屏 θ=0、y=0.5
    const slope = ray('ray-slope');
    expect(slope.status).toBe('screen');
    const lposEvent = slope.events.find((e) => e.elementId === group.elements[2].id)!;
    expect(lposEvent.after!.theta).toBeCloseTo(0, 12);
    expect(slope.screen!.theta).toBeCloseTo(0, 12);
    expect(slope.screen!.y).toBeCloseTo(0.5, 9);
  });

  it('同位多片薄透镜 + 零终传播：顺序逐件作用，总斜率为各镜贡献之和', () => {
    const group: PxGroup = {
      id: 'g-co',
      name: 'co-located',
      screenX: 5,
      elements: [
        { id: 'l1', kind: 'lens', label: 'L1 f=10 @5', x: 5, f: 10, r: null },
        { id: 'l2', kind: 'lens', label: 'L2 f=20 @5', x: 5, f: 20, r: null },
      ],
    };
    const beam: PxBeam = { inputX: 5, rays: [{ id: 'r', label: '(2,0)', y: 2, theta: 0 }] };
    const ev = evalOk(group, beam);
    const t = ev.traces[0];
    expect(t.events.map((e) => e.elementId)).toEqual(['l1', 'l2']); // 保存顺序
    expect(t.screen!.y).toBeCloseTo(2, 12); // 零传播，y 不变
    expect(t.screen!.theta).toBeCloseTo(-0.3, 12); // -2/10 - 2/20
    // 参考与复合一致
    expect(ev.referenceCheck!.maxAbs).toBeLessThanOrEqual(PARAXIAL_TOL);
  });
});

describe('复合求值 vs 逐元件双精度参考（误差 ≤ 1e-8）', () => {
  it('所有内置稿（含 120 镜长稿）逐状态量偏差不超过 1e-8', () => {
    const cases = [
      canonicalFocusPreset(),
      canonicalStopPreset(),
      flagshipStopPreset(),
      edgeCasesPreset(),
      buildLongGroup({ lenses: 120, stops: 4, rays: 24 }),
      buildLongGroup({ lenses: 400, stops: 12, rays: 64 }),
    ];
    for (const { group, beam } of cases) {
      const check = verifyComposedAgainstReference(group, beam);
      expect(check.withinTolerance, `${group.name}: maxAbs=${check.maxAbs}`).toBe(true);
      expect(check.maxAbs).toBeLessThanOrEqual(PARAXIAL_TOL);
      expect(check.comparedScalars).toBeGreaterThan(0);
    }
  });

  it('20 组确定性随机镜组（含同位/零传播/有限口径透镜/负焦距）全部满足 1e-8', () => {
    const rand = lcg(20261203);
    for (let c = 0; c < 20; c++) {
      const n = 1 + Math.floor(rand() * 30);
      const elements: PxElement[] = [];
      let x = 0;
      let stopCount = 0;
      for (let i = 0; i < n; i++) {
        if (i > 0) x += Math.floor(rand() * 9); // d ∈ [0,8]，允许同位零传播
        const isStop = rand() < 0.3;
        if (isStop) {
          stopCount += 1;
          elements.push({ id: `e${c}-${i}`, kind: 'stop', label: `S${i}`, x, f: null, r: 0.3 + rand() * 4.7 });
        } else {
          const finite = rand() < 0.35;
          elements.push({
            id: `e${c}-${i}`,
            kind: 'lens',
            label: `L${i}`,
            x,
            f: (rand() < 0.25 ? -1 : 1) * (20 + rand() * 180),
            r: finite ? 0.5 + rand() * 5 : null,
          });
        }
      }
      const lastX = elements.length ? elements[elements.length - 1].x : 0;
      const group: PxGroup = { id: `rg${c}`, name: `random-${c}`, elements, screenX: lastX + 1 + Math.floor(rand() * 10) };
      const rays: PxRayInput[] = Array.from({ length: 8 }, (_, k) => ({
        id: `r${c}-${k}`,
        label: `r${k}`,
        y: -3 + (6 * k) / 7 + (rand() - 0.5) * 0.2,
        theta: -0.05 + rand() * 0.1,
      }));
      const beam: PxBeam = { inputX: 0, rays };
      const v = validateParaxial(group, beam);
      if (!v.ok) throw new Error(`随机组 ${c} 不应校验失败：${v.errors.join('；')}`);
      const check = verifyComposedAgainstReference(group, beam);
      expect(check.maxAbs, `group ${c} maxAbs=${check.maxAbs} perRay=${check.perRayMaxAbs.join(',')}`).toBeLessThanOrEqual(PARAXIAL_TOL);
    }
  });

  it('复合路径不跳过中间光阑：双光阑时只访问首个，且被挡线无后续事件', () => {
    const group: PxGroup = {
      id: 'g-two-stops',
      name: 'two stops',
      screenX: 30,
      elements: [
        { id: 'a1', kind: 'stop', label: '紧光阑 r=0.2 @5', x: 5, f: null, r: 0.2 },
        { id: 'a2', kind: 'stop', label: '宽光阑 r=10 @20', x: 20, f: null, r: 10 },
      ],
    };
    const beam: PxBeam = { inputX: 0, rays: [{ id: 'r', label: 'y=2', y: 2, theta: 0 }] };
    const ev = evalOk(group, beam);
    const t = ev.traces[0];
    expect(t.status).toBe('blocked');
    expect(t.block!.elementId).toBe('a1');
    expect(t.ops.apertureAccesses).toBe(1); // a2 未访问
    expect(t.events).toHaveLength(1);
    expect(ev.plan.aperturePlaneSeqs).toHaveLength(2); // 准备阶段知道两个真实口径
  });
});

describe('校验规则', () => {
  it('光阑必须有正口径、透镜 f 非零、位置非递减、传播距离非负、光束非空', () => {
    const badStop: PxGroup = { id: 'g1', name: '', screenX: 10, elements: [{ id: 'a', kind: 'stop', label: 'A', x: 1, f: null, r: null }] };
    expect(validateParaxial(badStop, { inputX: 0, rays: [{ id: 'r', label: '', y: 0, theta: 0 }] }).ok).toBe(false);

    const zeroF: PxGroup = { id: 'g2', name: '', screenX: 10, elements: [{ id: 'l', kind: 'lens', label: 'L', x: 0, f: 0, r: null }] };
    expect(validateParaxial(zeroF, { inputX: 0, rays: [{ id: 'r', label: '', y: 0, theta: 0 }] }).ok).toBe(false);

    const decreasing: PxGroup = {
      id: 'g3', name: '', screenX: 10,
      elements: [
        { id: 'l1', kind: 'lens', label: 'L1', x: 10, f: 10, r: null },
        { id: 'l2', kind: 'lens', label: 'L2', x: 5, f: 10, r: null },
      ],
    };
    const vd = validateParaxial(decreasing, { inputX: 0, rays: [{ id: 'r', label: '', y: 0, theta: 0 }] });
    expect(vd.ok).toBe(false);
    expect(vd.errors.join('；')).toContain('非递减');

    const negGap: PxGroup = { id: 'g4', name: '', screenX: 10, elements: [{ id: 'l', kind: 'lens', label: 'L', x: 2, f: 10, r: null }] };
    expect(validateParaxial(negGap, { inputX: 5, rays: [{ id: 'r', label: '', y: 0, theta: 0 }] }).ok).toBe(false);

    const screenBefore: PxGroup = { id: 'g5', name: '', screenX: 1, elements: [{ id: 'l', kind: 'lens', label: 'L', x: 5, f: 10, r: null }] };
    expect(validateParaxial(screenBefore, { inputX: 0, rays: [{ id: 'r', label: '', y: 0, theta: 0 }] }).ok).toBe(false);

    expect(validateParaxial(canonicalFocusPreset().group, { inputX: 0, rays: [] }).ok).toBe(false);

    // 负焦距 + 正口径透镜合法
    const okNeg = validateParaxial(edgeCasesPreset().group, edgeCasesPreset().beam);
    expect(okNeg.ok).toBe(true);
  });

  it('evaluateParaxial 对非法镜组返回 ok:false 且不抛异常', () => {
    const ev = evaluateParaxial({ id: 'x', name: '', screenX: 1, elements: [] }, { inputX: 0, rays: [] });
    expect(ev.ok).toBe(false);
    if (!ev.ok) expect(ev.errors.length).toBeGreaterThan(0);
  });
});

describe('代价仪表与长镜组基准', () => {
  it('长镜组统计矩阵准备 / 逐线乘加 / 口径访问计数且耗时非负', () => {
    const { group, beam } = buildLongGroup({ lenses: 120, stops: 4, rays: 24 });
    const ev = evalOk(group, beam);
    expect(ev.stats.elementCount).toBe(124);
    expect(ev.stats.lensCount).toBe(120);
    expect(ev.stats.finiteApertureCount).toBe(4);
    expect(ev.stats.rayCount).toBe(24);
    expect(ev.stats.prep.composes).toBeGreaterThanOrEqual(124);
    expect(ev.stats.prep.elementaryMatrices).toBeGreaterThan(124);
    expect(ev.stats.totalOps.matrixApplies).toBeGreaterThan(24 * 124);
    expect(ev.stats.totalOps.multiplications).toBe(ev.stats.totalOps.matrixApplies * 4);
    expect(ev.stats.totalOps.additions).toBe(ev.stats.totalOps.matrixApplies * 2);
    expect(ev.stats.totalOps.apertureAccesses).toBeGreaterThan(0);
    expect(ev.stats.prep.prepMs).toBeGreaterThanOrEqual(0);
    expect(ev.stats.evalMs).toBeGreaterThanOrEqual(0);
    // 准备阶段只依赖镜组：同一 plan 的口径点数量正确
    expect(ev.plan.aperturePlaneSeqs.length).toBe(4);
  });

  it('benchmarkMiddleLens 反复改中镜：每行可求值且参考偏差 ≤1e-8', () => {
    const { group, beam } = buildLongGroup({ lenses: 60, stops: 3, rays: 12 });
    const report = benchmarkMiddleLens(group, beam, 8);
    expect(report.rows).toHaveLength(8);
    expect(report.middleElementId).toBeTruthy();
    for (const row of report.rows) {
      expect(row.maxRefErr).not.toBeNull();
      expect(row.maxRefErr!).toBeLessThanOrEqual(PARAXIAL_TOL);
      expect(row.prepMs).toBeGreaterThanOrEqual(0);
    }
    expect(report.totalMs).toBeGreaterThanOrEqual(0);
    // 基准不修改原镜组
    const middleBefore = group.elements.find((e) => e.id === report.middleElementId)!;
    expect(middleBefore.f).toBe(80 + ((Math.floor(60 / 2) * 37) % 40));
  });
});

describe('JSON 导出 / 导入（导入后重新求值）', () => {
  it('导出包含元件与逐线状态；解析后仅凭元件+光束重算得到相同截光结论', () => {
    const { group, beam } = canonicalStopPreset();
    const ev = evalOk(group, beam);
    const bundle = buildParaxialBundle(group, beam, ev, 1234);
    expect(bundle.format).toBe('paraxial-lens-group-lab');
    expect(bundle.result).not.toBeNull();
    expect(bundle.result!.traces).toHaveLength(1);
    expect(bundle.result!.traces[0].timeline.length).toBeGreaterThan(3);
    const text = JSON.stringify(bundle);
    const parsed = parseParaxialBundle(text);
    expect(parsed.group.elements.map((e) => e.id)).toEqual(group.elements.map((e) => e.id));
    // 关键：导入后重新求值，而不是加载 bundle.result 里的旧坐标
    const reEv = evalOk(parsed.group, parsed.beam);
    expect(reEv.traces[0].status).toBe('blocked');
    expect(reEv.traces[0].block!.y).toBeCloseTo(1, 10);
    expect(reEv.traces[0].screen).toBeNull();
  });

  it('旗舰稿导出→解析→重算：9 线的通过/阻挡分布与原结果一致', () => {
    const { group, beam } = flagshipStopPreset();
    const ev = evalOk(group, beam);
    const parsed = parseParaxialBundle(JSON.stringify(buildParaxialBundle(group, beam, ev, 1)));
    const re = evalOk(parsed.group, parsed.beam);
    const statuses = ev.traces.map((t) => t.status).join(',');
    expect(re.traces.map((t) => t.status).join(',')).toBe(statuses);
    expect(re.stats.blockedCount).toBe(4);
  });

  it('拒绝错误格式与非法镜组 JSON', () => {
    expect(() => parseParaxialBundle('{"format":"nope"}')).toThrow(/格式/);
    const bad = {
      format: 'paraxial-lens-group-lab',
      exportVersion: 1,
      exportedAt: 1,
      group: { id: 'g', name: '', screenX: 10, elements: [{ id: 'a', kind: 'stop', label: 'A', x: 1, f: null, r: null }] },
      beam: { inputX: 0, rays: [{ id: 'r', label: '', y: 0, theta: 0 }] },
      result: null,
    };
    expect(() => parseParaxialBundle(JSON.stringify(bad))).toThrow(/不合法/);
  });
});

describe('SVG 导出（聚焦图 / 口径剖视）', () => {
  it('旗舰稿聚焦 SVG 含模型声明、矩阵约定、截光标记与全部光线，且被挡线不画到终屏', () => {
    const { group, beam } = flagshipStopPreset();
    const ev = evalOk(group, beam);
    const svg = buildParaxialFocusSvg(ev);
    expect(svg.startsWith('<?xml')).toBe(true);
    expect(svg).toContain('<svg');
    expect(svg).toContain('近轴 (y,θ) 线性 ABCD 教学模型');
    expect(svg).toContain('矩阵从右向左作用');
    expect(svg).toContain('截光 y=1.000'); // 题面 (2,0) 线在 y=1 被挡
    expect(svg).toContain('小孔光阑 A1');
    // 9 条光线 polyline + 9 个输入点
    expect((svg.match(/<polyline/g) ?? []).length).toBe(9);
    // 被挡标记（红圆 + 白叉）存在
    expect(svg).toContain('#ef4444');
    // 页脚逐线结论包含到屏与被挡
    expect(svg).toContain('到终屏 x=10');
    expect(svg).toContain('被挡，入射高度');
    expect(svg).toContain('未到达终屏');
  });

  it('口径剖视 SVG 为每个有限口径生成通光带与各线高度，长稿 4 个面板', () => {
    const flagBuilt = flagshipStopPreset();
    const flag = evalOk(flagBuilt.group, flagBuilt.beam);
    const apSvg = buildParaxialApertureSvg(flag);
    expect(apSvg).toContain('口径剖视');
    expect(apSvg).toContain('通光带 |y| ≤ r');
    expect(apSvg).toContain('y=0.500'); // 贴边光线刻度
    const longBuilt = buildLongGroup({ lenses: 60, stops: 4, rays: 12 });
    const long = evalOk(longBuilt.group, longBuilt.beam);
    const longAp = buildParaxialApertureSvg(long);
    // 每个口径面板一个通光带标题（4），外加页头副标题中出现一次同样短语
    expect((longAp.match(/通光带 \|y\| ≤ r（相等允许）/g) ?? []).length).toBe(5);
    expect((longAp.match(/<rect/g) ?? []).length).toBeGreaterThanOrEqual(4 * 4 + 1);
    // 24 条光线在剖视中各有一个数据点圆（含被挡/通过）
    expect((longAp.match(/<circle/g) ?? []).length).toBeGreaterThanOrEqual(12);
  });

  it('无有限口径时剖视 SVG 给出说明而非报错；bundle 允许 result=null', () => {
    const { group, beam } = canonicalFocusPreset();
    const ev = evalOk(group, beam);
    const ap = buildParaxialApertureSvg(ev);
    expect(ap).toContain('没有有限口径元件');
    const bundle = buildParaxialBundle(group, beam, null, 1);
    expect(bundle.result).toBeNull();
    expect(parseParaxialBundle(JSON.stringify(bundle)).group.elements).toHaveLength(1);
  });
});
