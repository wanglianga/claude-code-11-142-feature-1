/**
 * 近轴镜组教学模型（Paraxial Lens Group）。
 *
 * 与 src/engine/tracer.ts 的“基础精确几何光路”（大角度 Snell / 菲涅尔）**并列且相互独立**：
 * 本模块只实现小角近轴的 (y, θ) 线性 ABCD 模型，其中 θ 是斜率 dy/dx 的小角近似，
 * 不做任何大角度 Snell 追迹；界面与 UI 均显式标注这是另一套近轴教学模型，
 * 不得把本模型的落点/截光结论冒充精确几何追迹结果。
 *
 * 题面公式（严格按题面）：
 * - 光线状态 v = (y, θ)^T，y 为光轴高度，θ 为小角斜率；
 * - 距离 d ≥ 0 的传播：P(d) = [[1, d], [0, 1]]，即 (y + dθ, θ)；
 * - 焦距 f ≠ 0 的薄透镜：L(f) = [[1, 0], [-1/f, 1]]，即 (y, θ - y/f)；
 * - 矩阵作用于列向量，串联总矩阵 M = M_n … M_1，即**矩阵从右向左作用**（最先的变换在最右）；
 * - 元件在有序表中按保存顺序处理，轴向位置 x 非递减；x 相同即 d=0，按保存顺序逐件作用；
 * - 理想薄透镜可 r=null 表示无限通光，或声明有限正半口径 r>0；
 * - 独立光阑 kind='stop' 必须有有限正半口径 r>0；
 * - 有限口径在元件平面检查入射高度：|y| ≤ r 通过（相等允许），否则该线在本元件处被挡，
 *   被挡后不再传播（不会到达终屏，也不会访问后续口径）。
 *
 * 两套求值：
 * - traceRayReference：逐元件双精度直接公式参考实现（测试预言机）；
 * - traceRayComposed + preparePlan：开发者选用的复合求值——镜组级预先复合出每个平面的
 *   总矩阵（矩阵准备，与光线无关），逐线只做 2×2 矩阵乘加，并在每个真实口径处访问检查；
 *   复合只合并“不含口径检查的连续变换”，绝不跳过中间光阑，也不以终屏是否在屏内反推全程通过。
 * 两者逐状态量偏差由 verifyComposedAgainstReference 核对，要求绝对值 ≤ PARAXIAL_TOL(1e-8)。
 */

export const PARAXIAL_TOL = 1e-8;

/** 2×2 行主序矩阵 [a, b; c, d]，作用于列向量 [y, θ]^T */
export type Mat2 = [number, number, number, number];

export function matIdentity(): Mat2 {
  return [1, 0, 0, 1];
}

/** 传播矩阵 P(d) = [[1, d], [0, 1]]，d 必须非负（由校验保证） */
export function matPropagation(d: number): Mat2 {
  return [1, d, 0, 1];
}

/** 薄透镜矩阵 L(f) = [[1, 0], [-1/f, 1]]，f 非零；f>0 会聚，f<0 发散 */
export function matThinLens(f: number): Mat2 {
  return [1, 0, -1 / f, 1];
}

/** 矩阵乘法 A·B（先作用 B 再作用 A 时，总矩阵为 A·B） */
export function matMul(a: Mat2, b: Mat2): Mat2 {
  return [
    a[0] * b[0] + a[1] * b[2],
    a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2],
    a[2] * b[1] + a[3] * b[3],
  ];
}

/** 矩阵作用于状态：返回 [y', θ'] */
export function matApply(m: Mat2, y: number, theta: number): [number, number] {
  return [m[0] * y + m[1] * theta, m[2] * y + m[3] * theta];
}

/** 单步传播（参考公式）：(y + dθ, θ) */
export function propagateState(y: number, theta: number, d: number): PxState {
  return { y: y + d * theta, theta };
}

/** 单步薄透镜（参考公式）：(y, θ - y/f) */
export function thinLensState(y: number, theta: number, f: number): PxState {
  return { y, theta: theta - y / f };
}

// ---------------- 数据模型 ----------------

export interface PxState {
  y: number;
  theta: number;
}

export type PxElementKind = 'lens' | 'stop';

/** 有序光轴元件：透镜（f 非零，r 可空=无限通光）或独立光阑（r 必填且为正） */
export interface PxElement {
  id: string;
  kind: PxElementKind;
  label: string;
  /** 轴向位置 x；有序表内须非递减，同位按数组（保存）顺序处理 */
  x: number;
  /** 薄透镜焦距（正=会聚，负=发散）；stop 不使用，可为 null */
  f: number | null;
  /** 有限正半口径 r；null 表示无限通光（仅 lens 允许） */
  r: number | null;
}

export interface PxRayInput {
  id: string;
  label: string;
  /** 入射平面（beam.inputX）处的高度 */
  y: number;
  /** 入射小角斜率 θ = dy/dx */
  theta: number;
}

/** 入射束：独立于镜组保存的有限组光线，全部定义在同一入射平面 inputX */
export interface PxBeam {
  inputX: number;
  rays: PxRayInput[];
}

/** 镜组稿：有序元件表 + 终屏轴向位置 */
export interface PxGroup {
  id: string;
  name: string;
  elements: PxElement[];
  /** 终屏 x；须不小于最后一个元件 x */
  screenX: number;
}

export interface ParaxialValidation {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

// ---------------- 校验 ----------------

export function validateParaxial(
  group: Pick<PxGroup, 'elements' | 'screenX'>,
  beam: PxBeam,
): ParaxialValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const { elements } = group;

  if (!Number.isFinite(group.screenX)) errors.push('终屏位置 x 必须是有限数');
  if (!Number.isFinite(beam.inputX)) errors.push('入射平面位置 x 必须是有限数');
  if (beam.rays.length === 0) errors.push('入射束至少包含 1 条光线 (y, θ)');
  beam.rays.forEach((r, i) => {
    if (!Number.isFinite(r.y) || !Number.isFinite(r.theta)) {
      errors.push(`入射光线 #${i + 1}「${r.label}」的 y、θ 必须都是有限数`);
    }
  });

  const ids = new Set<string>();
  elements.forEach((e, i) => {
    if (!e.id) errors.push(`第 ${i + 1} 个元件缺少 id`);
    if (ids.has(e.id)) errors.push(`元件 id 重复：${e.id}`);
    ids.add(e.id);
    if (!Number.isFinite(e.x)) {
      errors.push(`元件「${e.label}」的轴向位置 x 不是有限数`);
    }
    if (i > 0 && Number.isFinite(e.x) && Number.isFinite(elements[i - 1].x) && e.x < elements[i - 1].x) {
      errors.push(
        `元件「${e.label}」x=${e.x} 小于前一元件「${elements[i - 1].label}」x=${elements[i - 1].x}：` +
          '有序元件表要求轴向位置非递减；相同位置按保存顺序处理',
      );
    }
    if (e.kind === 'lens') {
      if (e.f === null || !Number.isFinite(e.f) || e.f === 0) {
        errors.push(`薄透镜「${e.label}」焦距 f 必须为非零有限数（当前 ${String(e.f)}）`);
      }
      if (e.r !== null && (!Number.isFinite(e.r) || e.r <= 0)) {
        errors.push(`透镜「${e.label}」声明的有限半口径 r 必须为正数（当前 ${String(e.r)}）；无限通光请设为空`);
      }
    } else {
      if (e.r === null || !Number.isFinite(e.r) || e.r <= 0) {
        errors.push(`独立光阑「${e.label}」必须声明有限正半口径 r>0（当前 ${String(e.r)}）`);
      }
    }
  });

  if (elements.length > 0 && Number.isFinite(beam.inputX) && Number.isFinite(elements[0].x) && beam.inputX > elements[0].x) {
    errors.push(`入射平面 x=${beam.inputX} 在首个元件 x=${elements[0].x} 之后，首段传播距离为负`);
  }
  const lastX = elements.length > 0 ? elements[elements.length - 1].x : beam.inputX;
  if (Number.isFinite(group.screenX) && Number.isFinite(lastX) && group.screenX < lastX) {
    errors.push(`终屏 x=${group.screenX} 在最后元件 x=${lastX} 之前，末段传播距离为负`);
  }

  const finiteApertures = elements.filter((e) => e.r !== null);
  if (finiteApertures.length === 0) {
    warnings.push('镜组没有任何有限口径：所有光线都会到达终屏，无法演示中途截光');
  } else if (finiteApertures.length <= 2 && elements.length >= 8) {
    warnings.push('长镜组中只有少数有限光阑：复合求值会把无限通光透镜链整体复合，仅在真实口径处检查');
  }
  if (elements.length > 0 && elements.every((e) => e.kind === 'lens' && e.r === null)) {
    warnings.push('全部为无限通光薄透镜，没有口径检查点');
  }

  return { ok: errors.length === 0, errors, warnings };
}

/** 口径通过判定：|y| ≤ r，相等允许（题面明确“相等允许”） */
export function aperturePasses(y: number, r: number): boolean {
  return Math.abs(y) <= r;
}

export interface PxApertureRecord {
  r: number;
  /** 到达口径平面时的入射高度 */
  y: number;
  passed: boolean;
  /** 余量 r - |y|；≥0 表示通过，恰为 0 即贴边通过 */
  slack: number;
}

export function apertureRecord(y: number, r: number): PxApertureRecord {
  const ay = Math.abs(y);
  return { r, y, passed: ay <= r, slack: r - ay };
}

// ---------------- 逐线状态记录结构（两套求值共用） ----------------

export interface PxEvent {
  elementIndex: number;
  elementId: string;
  label: string;
  kind: PxElementKind;
  x: number;
  /** 自上一平面到本元件平面的传播距离（≥0，同位为 0） */
  gap: number;
  /** 传播到达、口径检查前的状态 */
  arrival: PxState;
  /** 本段传播矩阵 P(gap) */
  propagateMatrix: Mat2;
  /** 有限口径检查记录；无限通光元件为 null */
  aperture: PxApertureRecord | null;
  /** 元件作用后的状态（透镜折射后 / 光阑不变）；被挡时为 null */
  after: PxState | null;
  /** 元件自身矩阵 L(f) 或单位矩阵 */
  elementMatrix: Mat2;
  blocked: boolean;
}

export interface PxTimelineNode {
  seq: number;
  plane: string;
  x: number;
  y: number;
  theta: number;
  note: string;
  /** 本步基本变换矩阵（P(d) / L(f) / I），用于矩阵展示 */
  matrix?: Mat2;
  /** 从入射平面到本状态的复合总矩阵（仅复合求值路径填充） */
  totalMatrix?: Mat2;
  aperture?: PxApertureRecord;
  blocked?: boolean;
}

export interface PxBlockInfo {
  elementIndex: number;
  elementId: string;
  label: string;
  kind: PxElementKind;
  x: number;
  /** 被挡时的入射高度（题面基准例中为 y=1） */
  y: number;
  r: number;
}

export interface PxScreenHit {
  x: number;
  y: number;
  theta: number;
}

export interface PxRayOps {
  /** 实际处理到的元件数（被挡元件计入，其后元件不再访问） */
  elementVisits: number;
  /** 真实口径访问次数（每个有限口径一次，被挡后不再访问后续口径） */
  apertureAccesses: number;
  /** 复合路径的 2×2 矩阵作用（逐线乘加）次数 */
  matrixApplies: number;
  multiplications: number;
  additions: number;
}

export interface PxRayTrace {
  rayIndex: number;
  ray: PxRayInput;
  /** screen=到达终屏；blocked=在某口径处被挡 */
  status: 'screen' | 'blocked';
  events: PxEvent[];
  /** 逐件中间状态时间线（入射 → 每元件到达/作用 → 截光或终屏），供点击逐件查看 */
  timeline: PxTimelineNode[];
  block: PxBlockInfo | null;
  screen: PxScreenHit | null;
  /** 终止时刻斜率：到屏为屏上 θ；被挡为截光平面到达 θ */
  terminalTheta: number;
  ops: PxRayOps;
}

// ---------------- 矩阵准备（镜组级，与光线无关） ----------------

export interface PxPlanPlane {
  seq: number;
  kind: 'input' | 'element' | 'screen';
  x: number;
  elementIndex: number | null;
  elementId: string | null;
  label: string;
  gap: number;
  /** 入射状态 -> 本平面“到达”状态的复合总矩阵（含此前全部传播与透镜） */
  arrivalM: Mat2;
  /** 入射状态 -> 本平面元件作用后状态的复合总矩阵（screen 与 arrivalM 相同） */
  afterM: Mat2;
  /** 本平面这一段的基本传播矩阵 P(gap) */
  propagateM: Mat2;
  /** 元件自身矩阵 L(f)；screen/input 为 null */
  elementM: Mat2 | null;
  /** 该平面真实口径半口径；null=无口径检查点 */
  apertureR: number | null;
  isLens: boolean;
  f: number | null;
}

export interface PxMatrixPrepCounters {
  /** 构造的基本矩阵数（每个 P(d) 与每个 L(f)） */
  elementaryMatrices: number;
  /** 2×2 矩阵复合次数（每次复合 8 乘 4 加） */
  composes: number;
  /** 矩阵准备估算标量运算量（复合 12 次标量运算 + 基本矩阵构造） */
  prepScalarOps: number;
}

export interface PxPreparedPlan {
  inputX: number;
  screenX: number;
  planes: PxPlanPlane[];
  /** 所有真实口径检查点在 planes 中的 seq */
  aperturePlaneSeqs: number[];
  counters: PxMatrixPrepCounters;
}

/**
 * 矩阵准备：按有序元件表把传播与薄透镜变换复合成逐平面总矩阵。
 * 口径检查不产生矩阵（它是访问/判定点），但每个口径平面仍保留 arrivalM 供逐线取高度。
 */
export function preparePlan(group: PxGroup, beam: PxBeam): PxPreparedPlan {
  const planes: PxPlanPlane[] = [];
  let elementaryMatrices = 0;
  let composes = 0;

  planes.push({
    seq: 0,
    kind: 'input',
    x: beam.inputX,
    elementIndex: null,
    elementId: null,
    label: '入射平面',
    gap: 0,
    arrivalM: matIdentity(),
    afterM: matIdentity(),
    propagateM: matIdentity(),
    elementM: null,
    apertureR: null,
    isLens: false,
    f: null,
  });

  /** M：入射状态 -> 当前已处理平面“作用后”状态 */
  let m: Mat2 = matIdentity();
  let curX = beam.inputX;

  group.elements.forEach((e, i) => {
    const gap = e.x - curX;
    const p = matPropagation(gap);
    elementaryMatrices += 1;
    const arrivalM = matMul(p, m);
    composes += 1;

    let elementM: Mat2;
    let afterM: Mat2;
    if (e.kind === 'lens' && e.f !== null) {
      elementM = matThinLens(e.f);
      elementaryMatrices += 1;
      afterM = matMul(elementM, arrivalM);
      composes += 1;
    } else {
      elementM = matIdentity();
      afterM = arrivalM;
    }

    planes.push({
      seq: planes.length,
      kind: 'element',
      x: e.x,
      elementIndex: i,
      elementId: e.id,
      label: e.label,
      gap,
      arrivalM,
      afterM,
      propagateM: p,
      elementM,
      apertureR: e.r,
      isLens: e.kind === 'lens',
      f: e.f,
    });

    m = afterM;
    curX = e.x;
  });

  const gapScreen = group.screenX - curX;
  const pScreen = matPropagation(gapScreen);
  elementaryMatrices += 1;
  const screenM = matMul(pScreen, m);
  composes += 1;
  planes.push({
    seq: planes.length,
    kind: 'screen',
    x: group.screenX,
    elementIndex: null,
    elementId: null,
    label: '终屏',
    gap: gapScreen,
    arrivalM: screenM,
    afterM: screenM,
    propagateM: pScreen,
    elementM: null,
    apertureR: null,
    isLens: false,
    f: null,
  });

  return {
    inputX: beam.inputX,
    screenX: group.screenX,
    planes,
    aperturePlaneSeqs: planes.filter((p) => p.apertureR !== null).map((p) => p.seq),
    counters: {
      elementaryMatrices,
      composes,
      prepScalarOps: composes * 12 + elementaryMatrices * 2,
    },
  };
}

// ---------------- 参考求值：逐元件双精度直接公式 ----------------

function fmtNum(v: number): string {
  if (Number.isInteger(v)) return String(v);
  return v.toPrecision(6).replace(/\.?0+$/, '');
}

/**
 * 参考实现：每条光线走完整元件表，严格按题面公式逐件更新 (y, θ)，
 * 在每个有限口径处检查；被挡即终止。全部使用双精度直接标量运算，作为复合求值的预言机。
 */
export function traceRayReference(
  ray: PxRayInput,
  rayIndex: number,
  group: PxGroup,
  beam: PxBeam,
): PxRayTrace {
  let x = beam.inputX;
  let y = ray.y;
  let theta = ray.theta;
  const events: PxEvent[] = [];
  const timeline: PxTimelineNode[] = [
    {
      seq: 0,
      plane: '入射平面',
      x,
      y,
      theta,
      note: `指定入射状态 (y, θ) = (${fmtNum(y)}, ${fmtNum(theta)})`,
      matrix: matIdentity(),
    },
  ];

  let apertureAccesses = 0;
  let elementVisits = 0;
  let block: PxBlockInfo | null = null;
  let screen: PxScreenHit | null = null;
  let terminalTheta = theta;

  outer: for (let i = 0; i < group.elements.length; i++) {
    const e = group.elements[i];
    elementVisits += 1;
    const gap = e.x - x;
    const pMat = matPropagation(gap);

    // 传播变换 (y + dθ, θ)
    const arrival = propagateState(y, theta, gap);
    timeline.push({
      seq: timeline.length,
      plane: `元件 ${i + 1}/${group.elements.length} · ${e.label}｜传播到达`,
      x: e.x,
      y: arrival.y,
      theta: arrival.theta,
      note:
        gap === 0
          ? `零传播 d=0（同位）：状态不变 (y=${fmtNum(arrival.y)}, θ=${fmtNum(arrival.theta)})`
          : `传播 d=${fmtNum(gap)}：y ← y + dθ = ${fmtNum(arrival.y)}，θ 不变 = ${fmtNum(arrival.theta)}`,
      matrix: pMat,
    });

    let aperture: PxApertureRecord | null = null;
    if (e.r !== null) {
      apertureAccesses += 1;
      aperture = apertureRecord(arrival.y, e.r);
      if (!aperture.passed) {
        block = { elementIndex: i, elementId: e.id, label: e.label, kind: e.kind, x: e.x, y: arrival.y, r: e.r };
        timeline.push({
          seq: timeline.length,
          plane: `${e.label}｜口径检查（截光）`,
          x: e.x,
          y: arrival.y,
          theta: arrival.theta,
          note: `|y| = ${Math.abs(arrival.y).toPrecision(8)} > r = ${e.r}：在 x=${e.x}、y=${fmtNum(arrival.y)} 处被挡，其后不再传播`,
          aperture,
          blocked: true,
        });
        events.push({
          elementIndex: i,
          elementId: e.id,
          label: e.label,
          kind: e.kind,
          x: e.x,
          gap,
          arrival,
          propagateMatrix: pMat,
          aperture,
          after: null,
          elementMatrix: e.kind === 'lens' && e.f !== null ? matThinLens(e.f) : matIdentity(),
          blocked: true,
        });
        terminalTheta = arrival.theta;
        break outer;
      }
      timeline.push({
        seq: timeline.length,
        plane: `${e.label}｜口径检查通过`,
        x: e.x,
        y: arrival.y,
        theta: arrival.theta,
        note: `|y| = ${Math.abs(arrival.y).toPrecision(8)} ≤ r = ${e.r}（余量 ${aperture.slack.toPrecision(4)}），允许通过`,
        aperture,
      });
    }

    // 元件作用
    let after: PxState;
    let eMat: Mat2;
    if (e.kind === 'lens' && e.f !== null) {
      eMat = matThinLens(e.f);
      after = thinLensState(arrival.y, arrival.theta, e.f);
      timeline.push({
        seq: timeline.length,
        plane: `元件 ${i + 1} · ${e.label}｜薄透镜后`,
        x: e.x,
        y: after.y,
        theta: after.theta,
        note: `薄透镜 f=${e.f}：θ ← θ − y/f = ${fmtNum(after.theta)}（y 不变 = ${fmtNum(after.y)}）`,
        matrix: eMat,
      });
    } else {
      eMat = matIdentity();
      after = { ...arrival };
      timeline.push({
        seq: timeline.length,
        plane: `元件 ${i + 1} · ${e.label}｜光阑平面`,
        x: e.x,
        y: after.y,
        theta: after.theta,
        note: '独立光阑只做口径判定，不改变 (y, θ)',
        matrix: eMat,
      });
    }

    events.push({
      elementIndex: i,
      elementId: e.id,
      label: e.label,
      kind: e.kind,
      x: e.x,
      gap,
      arrival,
      propagateMatrix: pMat,
      aperture,
      after,
      elementMatrix: eMat,
      blocked: false,
    });

    x = e.x;
    y = after.y;
    theta = after.theta;
    terminalTheta = theta;
  }

  if (!block) {
    const gapScreen = group.screenX - x;
    const pScreen = matPropagation(gapScreen);
    const hit = propagateState(y, theta, gapScreen);
    screen = { x: group.screenX, y: hit.y, theta: hit.theta };
    terminalTheta = hit.theta;
    timeline.push({
      seq: timeline.length,
      plane: '终屏',
      x: group.screenX,
      y: screen.y,
      theta: screen.theta,
      note:
        gapScreen === 0
          ? `零传播到达终屏（与最后元件同位）：落点 y=${fmtNum(screen.y)}，出射斜率 θ=${fmtNum(screen.theta)}`
          : `末段传播 d=${fmtNum(gapScreen)} 到终屏：落点 y=${fmtNum(screen.y)}，出射斜率 θ=${fmtNum(screen.theta)}`,
      matrix: pScreen,
    });
  }

  return {
    rayIndex,
    ray,
    status: block ? 'blocked' : 'screen',
    events,
    timeline,
    block,
    screen,
    terminalTheta,
    ops: {
      elementVisits,
      apertureAccesses,
      matrixApplies: elementVisits,
      multiplications: 0,
      additions: 0,
    },
  };
}

// ---------------- 采用求值：矩阵复合 + 逐线乘加 + 真实口径访问 ----------------

/**
 * 复合求值（应用内默认采用）。
 *
 * 求值结构（开发者选择）：矩阵准备阶段已把“不含口径检查的连续变换”复合为每个平面的
 * 总矩阵；逐线在每个平面做一次 2×2 乘加得到该平面状态，在每个真实口径处做一次访问判定。
 * 口径检查点不被复合吞掉——被挡线在该平面立即终止，不会用终屏落点反推通过。
 */
export function traceRayComposed(
  ray: PxRayInput,
  rayIndex: number,
  plan: PxPreparedPlan,
): PxRayTrace {
  const y0 = ray.y;
  const th0 = ray.theta;
  const events: PxEvent[] = [];
  const timeline: PxTimelineNode[] = [
    {
      seq: 0,
      plane: '入射平面',
      x: plan.inputX,
      y: y0,
      theta: th0,
      note: `指定入射状态 (y, θ) = (${fmtNum(y0)}, ${fmtNum(th0)})`,
      matrix: matIdentity(),
      totalMatrix: matIdentity(),
    },
  ];

  let matrixApplies = 0;
  let apertureAccesses = 0;
  let elementVisits = 0;
  let block: PxBlockInfo | null = null;
  let screen: PxScreenHit | null = null;
  let terminalTheta = th0;

  const planes = plan.planes;
  for (let pi = 1; pi < planes.length; pi++) {
    const p = planes[pi];
    // 逐线乘加：v_arrival = arrivalM · v0
    const [yArr, thArr] = matApply(p.arrivalM, y0, th0);
    matrixApplies += 1;

    if (p.kind === 'screen') {
      screen = { x: p.x, y: yArr, theta: thArr };
      terminalTheta = thArr;
      timeline.push({
        seq: timeline.length,
        plane: '终屏（复合矩阵落点）',
        x: p.x,
        y: yArr,
        theta: thArr,
        note: `总矩阵作用于入射状态：终屏落点 y=${fmtNum(yArr)}，出射斜率 θ=${fmtNum(thArr)}`,
        matrix: p.propagateM,
        totalMatrix: p.arrivalM,
      });
      break;
    }

    elementVisits += 1;
    const arrival: PxState = { y: yArr, theta: thArr };
    timeline.push({
      seq: timeline.length,
      plane: `元件 ${(p.elementIndex ?? 0) + 1} · ${p.label}｜传播到达（复合）`,
      x: p.x,
      y: yArr,
      theta: thArr,
      note: `由复合总矩阵 M_arrival 逐线乘加得到：(y, θ) = (${fmtNum(yArr)}, ${fmtNum(thArr)})；本步传播 d=${fmtNum(p.gap)}`,
      matrix: p.propagateM,
      totalMatrix: p.arrivalM,
    });

    let aperture: PxApertureRecord | null = null;
    if (p.apertureR !== null) {
      // 真实口径访问：每个有限口径都在此检查，复合不能跳过
      apertureAccesses += 1;
      aperture = apertureRecord(yArr, p.apertureR);
      if (!aperture.passed) {
        block = {
          elementIndex: p.elementIndex ?? 0,
          elementId: p.elementId ?? '',
          label: p.label,
          kind: p.isLens ? 'lens' : 'stop',
          x: p.x,
          y: yArr,
          r: p.apertureR,
        };
        timeline.push({
          seq: timeline.length,
          plane: `${p.label}｜口径检查（截光）`,
          x: p.x,
          y: yArr,
          theta: thArr,
          note: `口径访问：|y| = ${Math.abs(yArr).toPrecision(8)} > r = ${p.apertureR}，在 y=${fmtNum(yArr)} 处被挡，后续复合矩阵不再作用于本线`,
          aperture,
          blocked: true,
          totalMatrix: p.arrivalM,
        });
        events.push({
          elementIndex: p.elementIndex ?? 0,
          elementId: p.elementId ?? '',
          label: p.label,
          kind: p.isLens ? 'lens' : 'stop',
          x: p.x,
          gap: p.gap,
          arrival,
          propagateMatrix: p.propagateM,
          aperture,
          after: null,
          elementMatrix: p.elementM ?? matIdentity(),
          blocked: true,
        });
        terminalTheta = thArr;
        break;
      }
      timeline.push({
        seq: timeline.length,
        plane: `${p.label}｜口径检查通过`,
        x: p.x,
        y: yArr,
        theta: thArr,
        note: `口径访问：|y| = ${Math.abs(yArr).toPrecision(8)} ≤ r = ${p.apertureR}（余量 ${aperture.slack.toPrecision(4)}）`,
        aperture,
        totalMatrix: p.arrivalM,
      });
    }

    let after: PxState;
    if (p.isLens && p.f !== null && p.elementM) {
      // 透镜作用后状态同样由预复合的 afterM 逐线乘加得到
      const [yAfter, thAfter] = matApply(p.afterM, y0, th0);
      matrixApplies += 1;
      after = { y: yAfter, theta: thAfter };
      timeline.push({
        seq: timeline.length,
        plane: `元件 ${(p.elementIndex ?? 0) + 1} · ${p.label}｜薄透镜后（复合）`,
        x: p.x,
        y: after.y,
        theta: after.theta,
        note: `L(f=${p.f}) 已并入总矩阵 M_after；逐线乘加得 θ=${fmtNum(after.theta)}`,
        matrix: p.elementM,
        totalMatrix: p.afterM,
      });
    } else {
      after = { ...arrival };
      timeline.push({
        seq: timeline.length,
        plane: `元件 ${(p.elementIndex ?? 0) + 1} · ${p.label}｜光阑平面`,
        x: p.x,
        y: after.y,
        theta: after.theta,
        note: '独立光阑只做口径判定，状态不变',
        matrix: p.elementM ?? matIdentity(),
        totalMatrix: p.afterM,
      });
    }

    events.push({
      elementIndex: p.elementIndex ?? 0,
      elementId: p.elementId ?? '',
      label: p.label,
      kind: p.isLens ? 'lens' : 'stop',
      x: p.x,
      gap: p.gap,
      arrival,
      propagateMatrix: p.propagateM,
      aperture,
      after,
      elementMatrix: p.elementM ?? matIdentity(),
      blocked: false,
    });
    terminalTheta = after.theta;
  }

  return {
    rayIndex,
    ray,
    status: block ? 'blocked' : 'screen',
    events,
    timeline,
    block,
    screen,
    terminalTheta,
    ops: {
      elementVisits,
      apertureAccesses,
      matrixApplies,
      multiplications: matrixApplies * 4,
      additions: matrixApplies * 2,
    },
  };
}

// ---------------- 结果汇总与参考核对 ----------------

export interface PxPrepStats {
  elementaryMatrices: number;
  composes: number;
  prepScalarOps: number;
  prepMs: number;
}

export interface PxEvalStats {
  evaluator: 'composed';
  elementCount: number;
  lensCount: number;
  finiteApertureCount: number;
  rayCount: number;
  prep: PxPrepStats;
  totalOps: PxRayOps;
  evalMs: number;
  /** 被挡光线数 / 到屏光线数 */
  blockedCount: number;
  reachedCount: number;
}

export interface PxReferenceCheck {
  /** 所有被比较状态量中的最大绝对误差 */
  maxAbsY: number;
  maxAbsTheta: number;
  maxAbs: number;
  comparedScalars: number;
  withinTolerance: boolean;
  tolerance: number;
  perRayMaxAbs: number[];
}

export interface PxEvaluationOk {
  ok: true;
  group: PxGroup;
  beam: PxBeam;
  plan: PxPreparedPlan;
  traces: PxRayTrace[];
  stats: PxEvalStats;
  referenceCheck: PxReferenceCheck | null;
}

export interface PxEvaluationError {
  ok: false;
  errors: string[];
  warnings: string[];
}

export type PxEvaluation = PxEvaluationOk | PxEvaluationError;

function zeroOps(): PxRayOps {
  return { elementVisits: 0, apertureAccesses: 0, matrixApplies: 0, multiplications: 0, additions: 0 };
}

function addOps(acc: PxRayOps, o: PxRayOps): PxRayOps {
  return {
    elementVisits: acc.elementVisits + o.elementVisits,
    apertureAccesses: acc.apertureAccesses + o.apertureAccesses,
    matrixApplies: acc.matrixApplies + o.matrixApplies,
    multiplications: acc.multiplications + o.multiplications,
    additions: acc.additions + o.additions,
  };
}

/** 逐状态量对比复合求值与逐元件双精度参考 */
export function verifyComposedAgainstReference(group: PxGroup, beam: PxBeam): PxReferenceCheck {
  const plan = preparePlan(group, beam);
  const perRayMaxAbs: number[] = [];
  let maxAbsY = 0;
  let maxAbsTheta = 0;
  let comparedScalars = 0;

  beam.rays.forEach((ray, i) => {
    const ref = traceRayReference(ray, i, group, beam);
    const comp = traceRayComposed(ray, i, plan);
    let rayMax = 0;
    const consider = (a: number, b: number, isTheta: boolean) => {
      const d = Math.abs(a - b);
      comparedScalars += 1;
      rayMax = Math.max(rayMax, d);
      if (isTheta) maxAbsTheta = Math.max(maxAbsTheta, d);
      else maxAbsY = Math.max(maxAbsY, d);
    };

    // 事件级状态（到达 / 作用后 / 口径高度 / 截光位置）
    const n = Math.min(ref.events.length, comp.events.length);
    for (let k = 0; k < n; k++) {
      const re = ref.events[k];
      const ce = comp.events[k];
      consider(re.arrival.y, ce.arrival.y, false);
      consider(re.arrival.theta, ce.arrival.theta, true);
      if (re.aperture && ce.aperture) consider(re.aperture.y, ce.aperture.y, false);
      if (re.after && ce.after) {
        consider(re.after.y, ce.after.y, false);
        consider(re.after.theta, ce.after.theta, true);
      }
    }
    if (ref.block && comp.block) {
      consider(ref.block.y, comp.block.y, false);
      consider(ref.block.x, comp.block.x, false);
    }
    if (ref.screen && comp.screen) {
      consider(ref.screen.y, comp.screen.y, false);
      consider(ref.screen.theta, comp.screen.theta, true);
      consider(ref.screen.x, comp.screen.x, false);
    }
    // 终止斜率
    consider(ref.terminalTheta, comp.terminalTheta, true);
    perRayMaxAbs.push(rayMax);
  });

  const maxAbs = Math.max(maxAbsY, maxAbsTheta);
  return {
    maxAbsY,
    maxAbsTheta,
    maxAbs,
    comparedScalars,
    withinTolerance: maxAbs <= PARAXIAL_TOL,
    tolerance: PARAXIAL_TOL,
    perRayMaxAbs,
  };
}

export interface EvaluateOptions {
  /** 是否同时跑逐元件参考并核对 1e-8（应用默认开启，供代价面板展示） */
  verify?: boolean;
  /** 注入计时起点（测试可传 performance 风格时钟；默认用 performance.now） */
  now?: () => number;
}

/**
 * 应用采用的求值入口：校验 → 矩阵准备（计时）→ 逐线复合乘加 + 口径访问（计时）
 * → 汇总代价 → 可选参考核对。返回结构化结果；校验失败返回 ok:false，不产生任何光线结果。
 */
export function evaluateParaxial(
  group: PxGroup,
  beam: PxBeam,
  opts: EvaluateOptions = {},
): PxEvaluation {
  const validation = validateParaxial(group, beam);
  if (!validation.ok) {
    return { ok: false, errors: validation.errors, warnings: validation.warnings };
  }
  const now = opts.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));

  const tPrep0 = now();
  const plan = preparePlan(group, beam);
  const prepMs = now() - tPrep0;

  const tEval0 = now();
  const traces = beam.rays.map((ray, i) => traceRayComposed(ray, i, plan));
  const evalMs = now() - tEval0;

  let totalOps = zeroOps();
  let blockedCount = 0;
  let reachedCount = 0;
  for (const t of traces) {
    totalOps = addOps(totalOps, t.ops);
    if (t.status === 'blocked') blockedCount += 1;
    else reachedCount += 1;
  }

  const stats: PxEvalStats = {
    evaluator: 'composed',
    elementCount: group.elements.length,
    lensCount: group.elements.filter((e) => e.kind === 'lens').length,
    finiteApertureCount: group.elements.filter((e) => e.r !== null).length,
    rayCount: beam.rays.length,
    prep: {
      elementaryMatrices: plan.counters.elementaryMatrices,
      composes: plan.counters.composes,
      prepScalarOps: plan.counters.prepScalarOps,
      prepMs,
    },
    totalOps,
    evalMs,
    blockedCount,
    reachedCount,
  };

  let referenceCheck: PxReferenceCheck | null = null;
  if (opts.verify ?? true) {
    referenceCheck = verifyComposedAgainstReference(group, beam);
  }

  return { ok: true, group, beam, plan, traces, stats, referenceCheck };
}

/** 仅跑参考实现（测试与“逐元件参考”对照按钮使用） */
export function evaluateReference(group: PxGroup, beam: PxBeam): PxRayTrace[] {
  const validation = validateParaxial(group, beam);
  if (!validation.ok) throw new Error(`镜组不合法：${validation.errors.join('；')}`);
  return beam.rays.map((ray, i) => traceRayReference(ray, i, group, beam));
}

/** 光线在聚焦图上的折线顶点：入射点 → 每个到达平面（被挡即止）→ 终屏 */
export function rayPathPoints(trace: PxRayTrace): Array<{ x: number; y: number }> {
  const pts: Array<{ x: number; y: number }> = [];
  // 入射点坐标取时间线首节点（即 beam.inputX 处的原始 (y, θ)）
  const inputNode = trace.timeline[0];
  pts.push({ x: inputNode.x, y: inputNode.y });
  for (const ev of trace.events) {
    pts.push({ x: ev.x, y: ev.arrival.y });
    if (ev.blocked) break;
  }
  if (trace.screen) pts.push({ x: trace.screen.x, y: trace.screen.y });
  return pts;
}

// ---------------- 代价基准：反复修改中间镜 ----------------

export interface PxBenchmarkRow {
  variant: string;
  middleF: number;
  prepMs: number;
  evalMs: number;
  blocked: number;
  reached: number;
  maxRefErr: number | null;
}

export interface PxBenchmarkReport {
  rows: PxBenchmarkRow[];
  totalMs: number;
  elementCount: number;
  rayCount: number;
  middleElementId: string | null;
}

/**
 * 代价基准：对镜组中“中间一片透镜”反复改焦距（多片无限通光镜 + 少数有限光阑的长镜组、
 * 多条平行线），逐次完整求值并记录矩阵准备/逐线乘加耗时与参考偏差，供界面观察修改代价。
 * 不修改传入的 group/beam（每次克隆）。
 */
export function benchmarkMiddleLens(
  group: PxGroup,
  beam: PxBeam,
  iterations = 12,
  now?: () => number,
): PxBenchmarkReport {
  const clock = now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const lensIndexes = group.elements.map((e, i) => (e.kind === 'lens' ? i : -1)).filter((i) => i >= 0);
  const middleIndex = lensIndexes.length > 0 ? lensIndexes[Math.floor(lensIndexes.length / 2)] : -1;
  const middle = middleIndex >= 0 ? group.elements[middleIndex] : null;
  const baseF = middle?.f ?? 100;
  const factors = [1, 0.8, 1.2, -1, 1.5, 0.6, 1.1, 0.9, 2, 0.5, -1.3, 1.05];
  const rows: PxBenchmarkRow[] = [];
  const tAll0 = clock();
  for (let k = 0; k < iterations; k++) {
    const f = Math.round(baseF * factors[k % factors.length] * 1000) / 1000;
    const clone: PxGroup = {
      ...group,
      elements: group.elements.map((e, i) => (i === middleIndex ? { ...e, f } : e)),
    };
    const ev = evaluateParaxial(clone, beam, { verify: false, now: clock });
    if (!ev.ok) {
      rows.push({ variant: `f=${f}`, middleF: f, prepMs: 0, evalMs: 0, blocked: 0, reached: 0, maxRefErr: null });
      continue;
    }
    const check = verifyComposedAgainstReference(clone, beam);
    rows.push({
      variant: `中镜 f=${fmtNum(f)}`,
      middleF: f,
      prepMs: ev.stats.prep.prepMs,
      evalMs: ev.stats.evalMs,
      blocked: ev.stats.blockedCount,
      reached: ev.stats.reachedCount,
      maxRefErr: check.maxAbs,
    });
  }
  return {
    rows,
    totalMs: clock() - tAll0,
    elementCount: group.elements.length,
    rayCount: beam.rays.length,
    middleElementId: middle?.id ?? null,
  };
}

// ---------------- 内置示例镜组 ----------------

let presetSeq = 0;
function pid(prefix: string): string {
  presetSeq += 1;
  return `${prefix}-preset-${presetSeq}`;
}

function parallelBeam(yValues: number[], inputX = 0): PxBeam {
  return {
    inputX,
    rays: yValues.map((y, i) => ({ id: `ray-p${presetSeq}-${i}`, label: `平行光 y=${fmtNum(y)}`, y, theta: 0 })),
  };
}

/**
 * 旗舰教学稿（默认）：f=10 无限通光薄镜 @x=0 + 半口径 0.5 独立光阑 @x=5 + 终屏 @x=10；
 * 9 条平行光 y∈{±2,±1.5,±1,±0.5,0}。
 * 题面基准线 (2,0)：透镜后 θ=-0.2，到 x=5 时 y≈1（复合矩阵恰得 1），|y|>0.5 在光阑处被挡；
 * y=±1 的光线到光阑恰为 y=±0.5 贴边通过；通过光阑的光线全部收拢到终屏 (10, 0)。
 */
export function flagshipStopPreset(): { group: PxGroup; beam: PxBeam } {
  const group: PxGroup = {
    id: pid('pxg'),
    name: '旗舰：平行光收拢与中途小孔',
    screenX: 10,
    elements: [
      { id: pid('pxe'), kind: 'lens', label: '会聚薄镜 L1（f=10，无限通光）', x: 0, f: 10, r: null },
      { id: pid('pxe'), kind: 'stop', label: '小孔光阑 A1（r=0.5 @x=5）', x: 5, f: null, r: 0.5 },
    ],
  };
  const beam = parallelBeam([2, 1.5, 1, 0.5, 0, -0.5, -1, -1.5, -2], 0);
  return { group, beam };
}

/** 题面最小基准：f=10 薄镜 + 10 单位传播，入射 (2,0) → 终屏 (0,-0.2)，无光阑 */
export function canonicalFocusPreset(): { group: PxGroup; beam: PxBeam } {
  const group: PxGroup = {
    id: pid('pxg'),
    name: '基准：f=10 薄镜后传播 10',
    screenX: 10,
    elements: [{ id: pid('pxe'), kind: 'lens', label: '薄镜 f=10', x: 0, f: 10, r: null }],
  };
  const beam: PxBeam = {
    inputX: 0,
    rays: [{ id: 'ray-canonical', label: '题面光线 (y=2, θ=0)', y: 2, theta: 0 }],
  };
  return { group, beam };
}

/** 题面截光基准：在聚焦稿镜后 5 单位加 r=0.5 光阑；(2,0) 在 y=1 处被挡，不能画到焦点 */
export function canonicalStopPreset(): { group: PxGroup; beam: PxBeam } {
  const group: PxGroup = {
    id: pid('pxg'),
    name: '基准：+5 处 r=0.5 光阑挡住 y=1 光线',
    screenX: 10,
    elements: [
      { id: pid('pxe'), kind: 'lens', label: '薄镜 f=10', x: 0, f: 10, r: null },
      { id: pid('pxe'), kind: 'stop', label: '光阑 r=0.5 @x=5', x: 5, f: null, r: 0.5 },
    ],
  };
  const beam: PxBeam = {
    inputX: 0,
    rays: [{ id: 'ray-canonical-stop', label: '题面光线 (y=2, θ=0)', y: 2, theta: 0 }],
  };
  return { group, beam };
}

/**
 * 边界覆盖稿：负焦距发散镜、同位多元件（x=0 处发散镜 + r=2 光阑，保存顺序镜先阑后）、
 * 零传播同位、恰贴口径（y=2 对 r=2、y=1 在 A1 处 y=0.5 对 r=0.5）、
 * 全挡/中途挡、带初始斜率光线。元件位置非递减。
 */
export function edgeCasesPreset(): { group: PxGroup; beam: PxBeam } {
  const group: PxGroup = {
    id: pid('pxg'),
    name: '边界集合：负焦距 / 同位 / 零传播 / 贴边 / 全挡',
    screenX: 30,
    elements: [
      { id: pid('pxe'), kind: 'lens', label: '发散镜 Lneg（f=-20 @x=0）', x: 0, f: -20, r: null },
      { id: pid('pxe'), kind: 'stop', label: '同位光阑 A0（r=2 @x=0，保存顺序在镜后）', x: 0, f: null, r: 2 },
      { id: pid('pxe'), kind: 'lens', label: '会聚镜 Lpos（f=10 @x=10）', x: 10, f: 10, r: null },
      { id: pid('pxe'), kind: 'stop', label: '小孔 A1（r=0.5 @x=20）', x: 20, f: null, r: 0.5 },
    ],
  };
  const beam: PxBeam = {
    inputX: 0,
    rays: [
      { id: 'ray-edge-a0', label: '贴 A0 边 (y=2,θ=0)', y: 2, theta: 0 },
      { id: 'ray-edge-a1', label: '贴 A1 边 (y=1,θ=0)', y: 1, theta: 0 },
      { id: 'ray-block-a0', label: 'A0 全挡 (y=3,θ=0)', y: 3, theta: 0 },
      { id: 'ray-block-a1', label: 'A1 中途挡 (y=1.5,θ=0)', y: 1.5, theta: 0 },
      { id: 'ray-slope', label: '带初斜率 (y=0,θ=0.05)', y: 0, theta: 0.05 },
      { id: 'ray-neg', label: '负焦距观察 (y=1,θ=0)', y: 1, theta: 0 },
    ],
  };
  return { group, beam };
}

export interface LongGroupOptions {
  lenses?: number;
  stops?: number;
  rays?: number;
  spacing?: number;
  tightStop?: boolean;
}

/**
 * 长镜组压力稿：多片无限通光薄透镜 + 仅少数有限光阑 + 多条平行线。
 * 透镜等距排列（全部 r=null），光阑插在透镜间隙中点；默认 120 镜 / 4 光阑 / 24 线。
 */
export function buildLongGroup(opts: LongGroupOptions = {}): { group: PxGroup; beam: PxBeam } {
  const lensCount = opts.lenses ?? 120;
  const stopCount = opts.stops ?? 4;
  const rayCount = opts.rays ?? 24;
  const spacing = opts.spacing ?? 10;
  const tightStop = opts.tightStop ?? true;

  const elements: PxElement[] = [];
  // 光阑均匀插在透镜之间的间隙中点（位置严格落在相邻透镜 x 之间，保证非递减）
  const stopAfterLens = new Map<number, number>(); // 透镜下标 -> 光阑序号
  for (let k = 0; k < stopCount; k++) {
    const frac = (k + 1) / (stopCount + 1);
    const lensIdx = Math.min(lensCount - 1, Math.max(0, Math.floor(lensCount * frac)));
    stopAfterLens.set(lensIdx, k);
  }
  let stopCreated = 0;
  for (let i = 0; i < lensCount; i++) {
    // 焦距在 80~119 间确定性变化，避免与任何测试随机源耦合
    const f = 80 + ((i * 37) % 40);
    elements.push({
      id: `px-long-l${i}`,
      kind: 'lens',
      label: `L${i + 1} f=${f}`,
      x: i * spacing,
      f,
      r: null, // 绝大多数镜为无限通光
    });
    const stopK = stopAfterLens.get(i);
    if (stopK !== undefined && stopCreated < stopCount) {
      const isTight = tightStop && stopK === Math.floor(stopCount / 2);
      elements.push({
        id: `px-long-a${stopK}`,
        kind: 'stop',
        label: isTight ? `紧光阑 A${stopK + 1} r=0.6` : `光阑 A${stopK + 1} r=6`,
        x: i * spacing + spacing / 2,
        f: null,
        r: isTight ? 0.6 : 6,
      });
      stopCreated += 1;
    }
  }

  const yMax = 2;
  const yValues = Array.from({ length: rayCount }, (_, k) =>
    rayCount === 1 ? 0 : -yMax + (2 * yMax * k) / (rayCount - 1),
  );
  const beam: PxBeam = {
    inputX: 0,
    rays: yValues.map((y, i) => ({ id: `px-long-ray-${i}`, label: `平行线 ${i + 1} y=${y.toFixed(2)}`, y, theta: 0 })),
  };
  const group: PxGroup = {
    id: 'px-long-group',
    name: `长镜组压力（${lensCount} 无限镜 / ${elements.filter((e) => e.kind === 'stop').length} 光阑 / ${rayCount} 线）`,
    elements,
    screenX: lensCount * spacing + 10,
  };
  return { group, beam };
}

/** 空白新镜组（一个默认无限透镜 + 一条默认光线） */
export function blankParaxialDraft(): { group: PxGroup; beam: PxBeam } {
  const group: PxGroup = {
    id: pid('pxg'),
    name: '我的近轴镜组',
    screenX: 20,
    elements: [{ id: pid('pxe'), kind: 'lens', label: '薄镜 L1', x: 0, f: 20, r: null }],
  };
  const beam: PxBeam = {
    inputX: 0,
    rays: [{ id: pid('ray'), label: '光线 1 (y=1, θ=0)', y: 1, theta: 0 }],
  };
  return { group, beam };
}

export const PARAXIAL_PRESETS: Array<{
  key: string;
  title: string;
  description: string;
  build: () => { group: PxGroup; beam: PxBeam };
}> = [
  { key: 'flagship', title: '旗舰：平行光收拢+小孔截光', description: 'f=10 镜、x=5 处 r=0.5 光阑、9 条平行光；题面 (2,0) 在 y=1 被挡', build: flagshipStopPreset },
  { key: 'focus', title: '题面基准：f=10 + 传播 10', description: '入射 (2,0) → 终屏 (0,-0.2)', build: canonicalFocusPreset },
  { key: 'stop', title: '题面截光：+5 光阑 r=0.5', description: '(2,0) 到光阑 y=1，被挡，不画到焦点', build: canonicalStopPreset },
  { key: 'edge', title: '边界集合：负焦距/同位/贴边/全挡', description: '覆盖负 f、同位多元件、零传播、恰贴口径、全挡与中途挡', build: edgeCasesPreset },
  { key: 'long', title: '长镜组压力：多无限镜+少光阑', description: '120 片无限通光镜、4 个有限光阑、24 条平行线，可反复改中镜观察代价', build: () => buildLongGroup() },
];

// ---------------- 视图坐标映射（SVG 共用） ----------------

export interface PxMapper {
  width: number;
  height: number;
  padL: number;
  padR: number;
  padT: number;
  padB: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  /** 数据 x -> SVG x */
  X: (x: number) => number;
  /** 数据 y -> SVG y（y 轴翻转） */
  Y: (y: number) => number;
  /** 数据 y 方向的像素/单位比例 */
  yScale: number;
}

export function makePxMapper(
  bounds: { xMin: number; xMax: number; yMin: number; yMax: number },
  width: number,
  height: number,
  pad = { l: 56, r: 24, t: 28, b: 44 },
): PxMapper {
  const xSpan = Math.max(1e-9, bounds.xMax - bounds.xMin);
  const ySpan = Math.max(1e-9, bounds.yMax - bounds.yMin);
  const sx = (width - pad.l - pad.r) / xSpan;
  const sy = (height - pad.t - pad.b) / ySpan;
  return {
    width,
    height,
    padL: pad.l,
    padR: pad.r,
    padT: pad.t,
    padB: pad.b,
    xMin: bounds.xMin,
    xMax: bounds.xMax,
    yMin: bounds.yMin,
    yMax: bounds.yMax,
    yScale: sy,
    X: (x: number) => pad.l + (x - bounds.xMin) * sx,
    Y: (y: number) => pad.t + (bounds.yMax - y) * sy,
  };
}

/** 聚焦图数据范围：光轴方向覆盖入射面~终屏；高度覆盖全部光线顶点与口径/透镜符号 */
export function focusBounds(ev: PxEvaluationOk): { xMin: number; xMax: number; yMin: number; yMax: number } {
  let yLo = 0;
  let yHi = 0;
  for (const t of ev.traces) {
    for (const p of rayPathPoints(t)) {
      yLo = Math.min(yLo, p.y);
      yHi = Math.max(yHi, p.y);
    }
  }
  for (const e of ev.group.elements) {
    if (e.r !== null) {
      yLo = Math.min(yLo, -e.r);
      yHi = Math.max(yHi, e.r);
    }
    // 无限通光透镜的符号高度按光线范围外扩
  }
  const yPad = Math.max(0.6, (yHi - yLo) * 0.18);
  return {
    xMin: ev.beam.inputX,
    xMax: ev.group.screenX,
    yMin: yLo - yPad,
    yMax: yHi + yPad,
  };
}

/** 确定性内容签名（用于状态/调试；不参与结果正确性） */
export function paraxialSignature(group: PxGroup, beam: PxBeam): string {
  const payload = JSON.stringify({ g: group.elements, s: group.screenX, b: beam });
  let h = 0x811c9dc5;
  for (let i = 0; i < payload.length; i++) {
    h ^= payload.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}
