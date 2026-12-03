/**
 * 近轴镜组模式主界面（与 GeometryApp 的精确几何模式并列，由 App 顶层切换）。
 *
 * 布局沿用工程框架：顶部工具条（模式切换 / 草稿 / 示例 / 撤销重做 / 换序 / 导入导出），
 * 左栏镜组稿与入射束编辑 + 代价仪表，中栏聚焦图/口径剖视，右栏结果表与逐件检查器。
 * 所有数值来自 useParaxialLab 的已提交求值；快速修改时旧结果标“待算”，
 * 异步旧矩阵由 LatestTokenGate 拦截，绝不回写当前表。
 */
import { useMemo, useRef, useState } from 'react';
import { useParaxialLab, type ParaxialLabApi } from '../state/useParaxialLab';
import {
  PARAXIAL_PRESETS,
  validateParaxial,
  type Mat2,
  type PxElement,
  type PxEvaluationOk,
  type PxRayTrace,
} from '../engine/paraxial';
import {
  buildParaxialApertureSvg,
  buildParaxialBundle,
  buildParaxialFocusSvg,
  parseParaxialBundle,
  pxRayColor,
} from '../engine/paraxialExport';
import { downloadText, readTextFile, safeFileName } from './download';
import { fmtPx } from './format';
import { ModeSwitch } from './ModeSwitch';
import { ParaxialApertureSvg, ParaxialFocusSvg } from './ParaxialSvg';

export default function ParaxialApp({ onSwitchGeometry }: { onSwitchGeometry: () => void }) {
  const lab = useParaxialLab();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [reorderOpen, setReorderOpen] = useState(false);

  const validation = useMemo(
    () => (lab.group && lab.beam ? validateParaxial(lab.group, lab.beam) : null),
    [lab.group, lab.beam],
  );

  if (!lab.ready || !lab.record || !lab.group || !lab.beam) {
    return <div className="boot">正在打开近轴镜组工作台（IndexedDB）…</div>;
  }
  const group = lab.group;
  const beam = lab.beam;

  const ev: PxEvaluationOk | null = lab.result?.ok ? lab.result : null;
  const selectedIndex =
    ev && lab.selectedRayId ? ev.traces.findIndex((t) => t.ray.id === lab.selectedRayId) : -1;
  const selectedTrace: PxRayTrace | null = selectedIndex >= 0 && ev ? ev.traces[selectedIndex] : null;
  const computing = lab.computeState === 'computing';

  const selectRay = (i: number | null) => {
    if (i === null || !ev) {
      lab.actions.setSelectedRayId(null);
      return;
    }
    lab.actions.setSelectedRayId(ev.traces[i]?.ray.id ?? null);
  };

  const onExportJson = () => {
    // 导出只采用已提交结果对应的同一镜序与入射束，保证包内元件/光束/逐线状态一致
    const g = ev?.group ?? group;
    const b = ev?.beam ?? beam;
    const bundle = buildParaxialBundle(g, b, ev, Date.now());
    downloadText(`${safeFileName(group.name)}-近轴镜组.json`, JSON.stringify(bundle, null, 2), 'application/json');
  };

  const onExportSvg = () => {
    if (!ev) return;
    const svg =
      lab.view === 'focus'
        ? buildParaxialFocusSvg(ev, selectedIndex >= 0 ? selectedIndex : null)
        : buildParaxialApertureSvg(ev);
    downloadText(
      `${safeFileName(group.name)}-${lab.view === 'focus' ? '聚焦图' : '口径剖视'}.svg`,
      svg,
      'image/svg+xml',
    );
  };

  const onImport = async (file: File) => {
    try {
      const text = await readTextFile(file);
      const bundle = parseParaxialBundle(text);
      lab.actions.importBundle(bundle);
      window.alert(`近轴镜组导入成功：${bundle.group.name}。已按导入的元件表与入射束重新求值（未加载旧光线坐标）。`);
    } catch (e) {
      window.alert(`导入失败：${(e as Error).message}`);
    }
  };

  return (
    <div className="app px-app">
      <header className="topbar px-topbar">
        <div className="brand">🔬 近轴镜组实验台 <span>Paraxial Lens Group · (y,θ)</span></div>
        <ModeSwitch mode="paraxial" onSwitch={(m) => m === 'geometry' && onSwitchGeometry()} />
        <div className="toolbar">
          <label className="scene-select">
            镜组稿
            <select value={lab.record.id} onChange={(e) => void lab.actions.openDraft(e.target.value)}>
              {lab.records
                .slice()
                .sort((a, b) => b.updatedAt - a.updatedAt)
                .map((r) => (
                  <option key={r.id} value={r.id}>{r.group.name}</option>
                ))}
            </select>
          </label>
          <label className="scene-select">
            内置示例
            <select value="" onChange={(e) => { if (e.target.value) lab.actions.createFromPreset(e.target.value); }}>
              <option value="">— 选择后新建草稿 —</option>
              {PARAXIAL_PRESETS.map((p) => (
                <option key={p.key} value={p.key} title={p.description}>{p.title}</option>
              ))}
            </select>
          </label>
          <button onClick={lab.actions.createBlank}>新建镜组</button>
          <button onClick={lab.actions.undoGroup} disabled={!lab.record.past.length}>撤销</button>
          <button onClick={lab.actions.redoGroup} disabled={!lab.record.future.length}>重做</button>
          <button onClick={() => setReorderOpen(true)}>换序…</button>
          <button onClick={() => fileRef.current?.click()}>导入 JSON</button>
          <button onClick={onExportJson} disabled={computing}>导出 JSON</button>
          <button onClick={onExportSvg} disabled={!ev || computing}>
            导出 SVG（{lab.view === 'focus' ? '聚焦' : '剖视'}）
          </button>
          <button
            className="danger"
            onClick={() => {
              if (lab.record && window.confirm(`删除近轴镜组「${lab.record.group.name}」及其结果缓存？`)) {
                void lab.actions.removeDraft(lab.record.id);
              }
            }}
          >
            删除稿
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onImport(f);
              e.target.value = '';
            }}
          />
        </div>
      </header>

      <main className="layout px-layout">
        <aside className="sidebar left px-sidebar">
          <GroupPanel lab={lab} validation={validation} onOpenReorder={() => setReorderOpen(true)} />
          <BeamPanel lab={lab} selectedRayId={lab.selectedRayId} />
          <CostPanel lab={lab} ev={ev} />
        </aside>

        <section className="canvas-wrap px-canvas-wrap">
          <div className="canvas-head">
            <h1>{lab.group.name}</h1>
            <div className="meta-line">
              签名 {lab.signature} · {lab.group.elements.length} 元件 · {lab.beam.rays.length} 入射光线
              {computing ? <span className="px-status computing">● 结果待算/重算中…</span> :
                lab.computeState === 'invalid' ? <span className="px-status invalid">● 校验未通过</span> :
                  <span className="px-status ready">● 已按当前镜组与光束求值</span>}
            </div>
            <div className="px-disclaimer">
              ⚠ 本页是<b>独立的近轴教学模型</b>：状态为高度 y 与小角斜率 θ，使用线性 ABCD 矩阵；
              不是大角度 Snell / 菲涅尔精确追迹，落点与截光结论不得冒充「精确几何光路」模式的结果。
              矩阵按列向量 (y,θ)ᵀ 定义，串联时<b>矩阵从右向左作用</b>。
            </div>
            <div className="px-view-row">
              <div className="px-view-toggle" role="tablist" aria-label="视图切换">
                <button className={lab.view === 'focus' ? 'active' : ''} onClick={() => lab.actions.setView('focus')}>聚焦图</button>
                <button className={lab.view === 'aperture' ? 'active' : ''} onClick={() => lab.actions.setView('aperture')}>口径剖视</button>
              </div>
              <span className="hint">点击光线/结果行查看逐件状态；被挡光线只画到首个截光点。</span>
            </div>
          </div>

          {computing && ev && (
            <div className="stale-banner">镜组或入射束已修改：下表与图暂为上一次已提交结果，新矩阵求值完成后整体替换；旧异步矩阵不会回写。</div>
          )}

          <div className="px-canvas">
            {ev ? (
              lab.view === 'focus' ? (
                <ParaxialFocusSvg ev={ev} selectedRayIndex={selectedIndex >= 0 ? selectedIndex : null} onSelectRay={selectRay} />
              ) : (
                <ParaxialApertureSvg ev={ev} selectedRayIndex={selectedIndex >= 0 ? selectedIndex : null} onSelectRay={selectRay} />
              )
            ) : (
              <div className="px-canvas-placeholder">
                {validation && !validation.ok ? (
                  <div className="err-box">
                    镜组校验未通过，未产生结果：
                    <ul>{validation.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
                  </div>
                ) : (
                  <p>正在准备矩阵并逐线求值…</p>
                )}
              </div>
            )}
          </div>
          <p className="hint canvas-hint">
            基准自检：f=10 薄镜 + 10 单位传播、入射 (2,0) 应到终屏 (0,-0.2)；镜后 5 单位加 r=0.5 光阑时，
            该线在 y≈1 处被挡（|y|&gt;r），不会继续画到焦点。
          </p>
        </section>

        <aside className="sidebar right px-sidebar">
          <ResultTable lab={lab} ev={ev} selectedRayId={lab.selectedRayId} onSelectRayId={lab.actions.setSelectedRayId} />
          <RayInspector trace={selectedTrace} index={selectedIndex} />
        </aside>
      </main>

      {reorderOpen && lab.group && (
        <ReorderDialog
          elements={lab.group.elements}
          onCancel={() => setReorderOpen(false)}
          onConfirm={(ids) => {
            lab.actions.commitReorder(ids);
            setReorderOpen(false);
          }}
        />
      )}
    </div>
  );
}

// ---------------- 通用小控件 ----------------

function NumField({ label, value, step = 1, onValue, title }: {
  label: string;
  value: number | null;
  step?: number;
  onValue: (v: number | null) => void;
  title?: string;
}) {
  return (
    <label className="num-field" title={title}>
      <span>{label}</span>
      <input
        type="number"
        step={step}
        value={value === null || !Number.isFinite(value) ? '' : value}
        onChange={(e) => {
          const raw = e.target.value;
          if (raw === '') {
            onValue(null);
            return;
          }
          const v = Number(raw);
          if (Number.isFinite(v)) onValue(v);
        }}
      />
    </label>
  );
}

function MatrixView({ m, caption }: { m: Mat2; caption: string }) {
  return (
    <div className="px-matrix">
      <span className="px-matrix-caption">{caption}</span>
      <div className="px-matrix-grid">
        <span className="px-bracket-l" />
        {m.map((v, i) => (
          <span key={i} className="px-matrix-cell">{fmtPx(v, 5)}</span>
        ))}
        <span className="px-bracket-r" />
      </div>
    </div>
  );
}

// ---------------- 左栏：镜组编辑 ----------------

function GroupPanel({ lab, validation, onOpenReorder }: {
  lab: ParaxialLabApi;
  validation: ReturnType<typeof validateParaxial> | null;
  onOpenReorder: () => void;
}) {
  const g = lab.group!;
  const { actions } = lab;
  return (
    <section className="panel">
      <h2>镜组稿 · 有序光轴元件
        <span className="badge px-badge">{g.elements.length} 件</span>
      </h2>
      <label className="num-field">
        <span>镜组名称</span>
        <input className="name-input" value={g.name} onChange={(e) => actions.renameGroup(e.target.value)} />
      </label>
      <NumField label="终屏轴向位置 x_screen" value={g.screenX} step={1}
        onValue={(v) => v !== null && actions.setScreenX(v)} />
      <div className="btn-row">
        <button onClick={() => actions.addElement('lens')}>＋薄透镜</button>
        <button onClick={() => actions.addElement('stop')}>＋独立光阑</button>
        <button onClick={onOpenReorder}>换序…</button>
        <button onClick={actions.undoGroup} disabled={!lab.record?.past.length}>撤销</button>
        <button onClick={actions.redoGroup} disabled={!lab.record?.future.length}>重做</button>
      </div>
      <ol className="px-element-list">
        {g.elements.map((e, i) => (
          <li key={e.id} className={`px-element px-element-${e.kind}`}>
            <div className="px-element-head">
              <span className={`chip chip-${e.kind}`}>{e.kind === 'lens' ? '透镜' : '光阑'} #{i + 1}</span>
              <input
                className="name-input"
                value={e.label}
                onChange={(ev) => actions.updateElement(e.id, { label: ev.target.value })}
                aria-label="元件名称"
              />
              <button className="mini" title="上移：保存顺序提前" disabled={i === 0}
                onClick={() => actions.moveElement(e.id, -1)}>↑</button>
              <button className="mini" title="下移：保存顺序靠后" disabled={i === g.elements.length - 1}
                onClick={() => actions.moveElement(e.id, 1)}>↓</button>
              <button className="mini danger" title="删除元件" onClick={() => actions.removeElement(e.id)}>删</button>
            </div>
            <div className="device-fields px-element-fields">
              <NumField label="轴向位置 x（非递减）" value={e.x} step={0.5}
                onValue={(v) => v !== null && actions.updateElement(e.id, { x: v })} />
              {e.kind === 'lens' ? (
                <>
                  <NumField label="焦距 f（非零；负=发散）" value={e.f} step={1}
                    onValue={(v) => v !== null && actions.updateElement(e.id, { f: v })} />
                  <label className="num-field">
                    <span>通光口径</span>
                    <select
                      value={e.r === null ? 'inf' : 'finite'}
                      onChange={(ev) =>
                        actions.updateElement(e.id, { r: ev.target.value === 'inf' ? null : e.r ?? 1 })
                      }
                    >
                      <option value="inf">理想薄镜 · 无限通光</option>
                      <option value="finite">有限正半口径 r</option>
                    </select>
                  </label>
                  {e.r !== null && (
                    <NumField label="半口径 r &gt; 0" value={e.r} step={0.1}
                      onValue={(v) => v !== null && actions.updateElement(e.id, { r: v })} />
                  )}
                </>
              ) : (
                <NumField label="半口径 r（独立光阑必填，&gt;0）" value={e.r} step={0.1}
                  onValue={(v) => v !== null && actions.updateElement(e.id, { r: v })} />
              )}
            </div>
          </li>
        ))}
        {g.elements.length === 0 && <li className="hint">尚无元件：可添加薄透镜或独立光阑；无元件时仅做入射面到终屏的传播。</li>}
      </ol>
      {validation && validation.errors.length > 0 && (
        <div className="err-box">
          <div>镜组校验未通过（已暂停结果更新）：</div>
          <ul>{validation.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
        </div>
      )}
      {validation && validation.warnings.length > 0 && (
        <div className="warn-box">
          {validation.warnings.map((w, i) => <div key={i}>⚠ {w}</div>)}
        </div>
      )}
      <p className="hint">
        求值顺序＝有序表的保存顺序；位置 x 非递减，x 相同即零传播，按保存顺序逐件作用。
        有限口径在元件平面检查 |y|≤r（相等通过），被挡后不再传播。
      </p>
    </section>
  );
}

// ---------------- 左栏：入射束 ----------------

function BeamPanel({ lab, selectedRayId }: { lab: ParaxialLabApi; selectedRayId: string | null }) {
  const b = lab.beam!;
  const { actions } = lab;
  const [count, setCount] = useState(9);
  const [yMax, setYMax] = useState(2);
  return (
    <section className="panel">
      <h2>入射束 · 独立保存
        <span className="badge px-badge">{b.rays.length} 条 (y,θ)</span>
      </h2>
      <NumField label="入射平面 x₀（光线状态定义在此平面）" value={b.inputX} step={1}
        onValue={(v) => v !== null && actions.setInputX(v)} />
      <div className="btn-row">
        <button className="primary" onClick={actions.addRay}>＋指定光线 (y,θ)</button>
      </div>
      <div className="px-fill-row">
        <label>平行束条数
          <input type="number" min={1} max={200} value={count}
            onChange={(e) => setCount(Math.max(1, Math.min(200, Math.round(Number(e.target.value) || 1))))} />
        </label>
        <label>半高 |y|≤
          <input type="number" min={0.01} step={0.5} value={yMax}
            onChange={(e) => setYMax(Number(e.target.value) || 1)} />
        </label>
        <button onClick={() => actions.fillParallelBeam(count, yMax)}>生成平行束</button>
      </div>
      <ul className="px-ray-list">
        {b.rays.map((r, i) => (
          <li key={r.id} className={`px-ray-item${selectedRayId === r.id ? ' selected' : ''}`}>
            <div className="px-ray-head">
              <span className="px-ray-dot" style={{ background: pxRayColor(i) }} />
              <input className="name-input" value={r.label}
                onChange={(e) => actions.updateRay(r.id, { label: e.target.value })} aria-label="光线名称" />
              <button className="mini danger" onClick={() => actions.removeRay(r.id)}>删</button>
            </div>
            <div className="device-fields">
              <NumField label="初始高度 y" value={r.y} step={0.1}
                onValue={(v) => v !== null && actions.updateRay(r.id, { y: v })} />
              <NumField label="小角斜率 θ=dy/dx" value={r.theta} step={0.01}
                onValue={(v) => v !== null && actions.updateRay(r.id, { theta: v })} />
            </div>
          </li>
        ))}
      </ul>
      <p className="hint">
        入射束与镜组稿分开保存：改光束只触发重算，不改动任何元件；改镜组后旧光束结果标记待算。
      </p>
    </section>
  );
}

// ---------------- 左栏：代价仪表 ----------------

function CostPanel({ lab, ev }: { lab: ParaxialLabApi; ev: PxEvaluationOk | null }) {
  const [stressLenses, setStressLenses] = useState(120);
  const [stressRays, setStressRays] = useState(24);
  const maxEval = Math.max(1, ...lab.costHistory.map((t) => t.evalMs));
  return (
    <section className="panel">
      <h2>矩阵准备 · 逐线乘加 · 口径访问</h2>
      {ev ? (
        <table className="stats-table">
          <tbody>
            <tr><td>求值结构</td><td>镜组级复合矩阵 + 逐线乘加 + 真实口径检查</td></tr>
            <tr><td>基本矩阵构造 P/L</td><td>{ev.stats.prep.elementaryMatrices} 个</td></tr>
            <tr><td>矩阵复合（准备阶段）</td><td>{ev.stats.prep.composes} 次（≈{ev.stats.prep.prepScalarOps} 标量运算）</td></tr>
            <tr><td>矩阵准备耗时</td><td>{ev.stats.prep.prepMs.toFixed(3)} ms</td></tr>
            <tr><td>逐线矩阵作用（乘加）</td><td>{ev.stats.totalOps.matrixApplies} 次</td></tr>
            <tr><td>　其中乘法 / 加法</td><td>{ev.stats.totalOps.multiplications} / {ev.stats.totalOps.additions}</td></tr>
            <tr><td>口径访问次数</td><td><strong>{ev.stats.totalOps.apertureAccesses}</strong>（被挡线提前终止）</td></tr>
            <tr><td>逐线求值总耗时</td><td>{ev.stats.evalMs.toFixed(3)} ms（{ev.stats.rayCount} 线 × {ev.stats.elementCount} 件）</td></tr>
            <tr><td>到屏 / 被挡</td><td><span className="px-ok-text">{ev.stats.reachedCount}</span> / <span className="px-block-text">{ev.stats.blockedCount}</span></td></tr>
            {ev.referenceCheck && (
              <tr className={ev.referenceCheck.withinTolerance ? '' : 'bad-row'}>
                <td>对逐元件双精度参考最大偏差</td>
                <td>
                  {ev.referenceCheck.maxAbs.toExponential(3)}
                  {ev.referenceCheck.withinTolerance
                    ? <span className="badge ok"> ≤1e-8 ✓（{ev.referenceCheck.comparedScalars} 状态量）</span>
                    : <span className="badge pending"> 超差！</span>}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      ) : (
        <p className="hint">求值完成后显示矩阵准备、逐线乘加与口径访问计数，以及与逐元件参考的 1e-8 核对。</p>
      )}

      {lab.costHistory.length > 1 && (
        <div className="px-cost-bars" title="最近每次修改后的逐线求值耗时（ms）">
          {lab.costHistory.slice(-16).map((t) => (
            <div key={t.key} className="px-cost-bar-col">
              <div className="px-cost-bar" style={{ height: `${Math.max(3, (t.evalMs / maxEval) * 100)}%` }}
                title={`#${t.key} eval=${t.evalMs.toFixed(2)}ms prep=${t.prepMs.toFixed(2)}ms 复合=${t.composes} 口径访问=${t.apertureAccesses}`} />
            </div>
          ))}
        </div>
      )}

      <div className="btn-row">
        <button onClick={lab.actions.runBenchmark} disabled={lab.benchmarkRunning}>
          {lab.benchmarkRunning ? '基准运行中…' : '反复改中镜 ×12 代价基准'}
        </button>
      </div>
      {lab.benchmark && (
        <details className="px-bench">
          <summary>基准报告：{lab.benchmark.elementCount} 元件 / {lab.benchmark.rayCount} 线，总 {lab.benchmark.totalMs.toFixed(1)} ms</summary>
          <table className="stats-table px-bench-table">
            <thead><tr><th>中镜变体</th><th>准备 ms</th><th>求值 ms</th><th>挡/达</th><th>参考最大偏差</th></tr></thead>
            <tbody>
              {lab.benchmark.rows.map((r, i) => (
                <tr key={i}>
                  <td>{r.variant}</td>
                  <td className="num">{r.prepMs.toFixed(2)}</td>
                  <td className="num">{r.evalMs.toFixed(2)}</td>
                  <td className="num">{r.blocked}/{r.reached}</td>
                  <td className="num">{r.maxRefErr === null ? '—' : r.maxRefErr.toExponential(1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}

      <details className="px-stress">
        <summary>生成长镜组压力草稿（多无限镜 + 4 少数光阑 + 多平行线）</summary>
        <div className="px-fill-row">
          <label>透镜数<input type="number" min={4} max={2000} value={stressLenses}
            onChange={(e) => setStressLenses(Number(e.target.value) || 120)} /></label>
          <label>光线数<input type="number" min={1} max={256} value={stressRays}
            onChange={(e) => setStressRays(Number(e.target.value) || 24)} /></label>
          <button onClick={() => lab.actions.createStressDraft(stressLenses, stressRays)}>生成压力稿</button>
        </div>
        <p className="hint">生成后在元件表中部找到中镜，反复改其 f，观察上方耗时柱与基准报告。</p>
      </details>
    </section>
  );
}

// ---------------- 右栏：结果表 ----------------

function ResultTable({ lab, ev, selectedRayId, onSelectRayId }: {
  lab: ParaxialLabApi;
  ev: PxEvaluationOk | null;
  selectedRayId: string | null;
  onSelectRayId: (id: string | null) => void;
}) {
  return (
    <section className="panel">
      <h2>结果表 · 终屏落点 / 出射斜率 / 首个截光</h2>
      {!ev ? (
        <p className="hint">
          {lab.computeState === 'invalid' ? '镜组不合法，请先修正左栏错误。' : '正在求值…'}
        </p>
      ) : (
        <div className="px-table-wrap">
          <table className="px-result-table">
            <thead>
              <tr>
                <th>#</th><th>入射光线</th><th>状态</th><th>终屏 y</th><th>出射 θ</th><th>首个截光位置</th>
              </tr>
            </thead>
            <tbody>
              {ev.traces.map((t, i) => {
                const selected = selectedRayId === t.ray.id;
                return (
                  <tr
                    key={t.ray.id}
                    className={`px-result-row${selected ? ' selected' : ''}${t.status === 'blocked' ? ' is-blocked' : ''}`}
                    onClick={() => onSelectRayId(selected ? null : t.ray.id)}
                    title="点击查看逐件中间状态"
                  >
                    <td><span className="px-ray-dot" style={{ background: pxRayColor(i) }} /></td>
                    <td className="px-ray-name" title={`(${fmtPx(t.ray.y)}, ${fmtPx(t.ray.theta)})`}>{t.ray.label}</td>
                    <td>
                      {t.status === 'screen'
                        ? <span className="badge ok">到屏</span>
                        : <span className="badge px-badge-block">被挡</span>}
                    </td>
                    <td className="num">{t.screen ? fmtPx(t.screen.y, 5) : '—'}</td>
                    <td className="num">{fmtPx(t.terminalTheta, 5)}</td>
                    <td className="px-block-cell">
                      {t.block
                        ? `${t.block.label} @x=${fmtPx(t.block.x, 2)}｜y=${fmtPx(t.block.y, 4)}&gt;r=${fmtPx(t.block.r, 2)}`
                        : '全程通过'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="hint">
        被挡光线的“出射 θ”列为截光平面斜率；终屏落点为 —。判定基于每个真实口径处的 |y|≤r，
        不以终屏是否落在屏内反推。
      </p>
    </section>
  );
}

// ---------------- 右栏：逐件检查器 ----------------

function RayInspector({ trace, index }: { trace: PxRayTrace | null; index: number }) {
  if (!trace) {
    return (
      <section className="panel">
        <h2>逐件状态检查器</h2>
        <p className="hint">点击聚焦图/剖视中的一条光线，或结果表中的一行，即可按元件顺序查看每个平面的 (y, θ)、口径判定与作用矩阵。</p>
      </section>
    );
  }
  return (
    <section className="panel px-inspector">
      <h2>逐件状态 · #{index + 1} {trace.ray.label}</h2>
      <table className="stats-table">
        <tbody>
          <tr><td>入射 (y₀, θ₀)</td><td>({fmtPx(trace.ray.y, 6)}, {fmtPx(trace.ray.theta, 6)})</td></tr>
          <tr>
            <td>结论</td>
            <td>
              {trace.status === 'screen' && trace.screen ? (
                <span className="px-ok-text">到达终屏 x={fmtPx(trace.screen.x, 2)}：y={fmtPx(trace.screen.y, 6)}，θ={fmtPx(trace.screen.theta, 6)}</span>
              ) : trace.block ? (
                <span className="px-block-text">在「{trace.block.label}」x={fmtPx(trace.block.x, 2)} 被挡：y={fmtPx(trace.block.y, 6)} &gt; r={fmtPx(trace.block.r, 3)}</span>
              ) : '—'}
            </td>
          </tr>
          <tr><td>元件访问 / 口径访问</td><td>{trace.ops.elementVisits} / {trace.ops.apertureAccesses}</td></tr>
          <tr><td>逐线矩阵乘加</td><td>{trace.ops.matrixApplies} 次（乘 {trace.ops.multiplications}、加 {trace.ops.additions}）</td></tr>
        </tbody>
      </table>
      <ol className="px-timeline">
        {trace.timeline.map((node) => (
          <li key={node.seq} className={`px-node${node.blocked ? ' blocked' : ''}${node.aperture && !node.aperture.passed ? ' blocked' : ''}`}>
            <div className="px-node-head">
              <span className="px-node-seq">{node.seq}</span>
              <span className="px-node-plane">{node.plane}</span>
              <span className="px-node-x">x={fmtPx(node.x, 2)}</span>
            </div>
            <div className="px-node-state">
              <span>y = <b>{fmtPx(node.y, 6)}</b></span>
              <span>θ = <b>{fmtPx(node.theta, 6)}</b></span>
            </div>
            <p className="px-node-note">{node.note}</p>
            {node.aperture && (
              <div className={`px-aperture-tag ${node.aperture.passed ? 'pass' : 'fail'}`}>
                口径访问：r={fmtPx(node.aperture.r, 3)}，|y|={fmtPx(Math.abs(node.aperture.y), 6)}，
                余量 r−|y|={fmtPx(node.aperture.slack, 6)} → {node.aperture.passed ? '通过（相等允许）' : '拦截'}
              </div>
            )}
            {node.matrix && <MatrixView m={node.matrix} caption="本步矩阵（作用于列向量，右乘链中最右/最近作用）" />}
            {node.totalMatrix && (
              <details className="px-total-matrix">
                <summary>从入射到本状态的复合总矩阵 M（矩阵准备产物）</summary>
                <MatrixView m={node.totalMatrix} caption="M_total" />
              </details>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

// ---------------- 换序对话框（确认/取消） ----------------

function ReorderDialog({ elements, onCancel, onConfirm }: {
  elements: PxElement[];
  onCancel: () => void;
  onConfirm: (orderedIds: string[]) => void;
}) {
  const [order, setOrder] = useState<PxElement[]>(() => structuredClone(elements));
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= order.length) return;
    const next = [...order];
    [next[i], next[j]] = [next[j], next[i]];
    setOrder(next);
  };
  return (
    <div className="modal-overlay" onClick={onCancel}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="调整元件保存顺序" onClick={(e) => e.stopPropagation()}>
        <h3>调整元件保存顺序（换序）</h3>
        <p className="hint">
          同位置（x 相同）的多个元件按此保存顺序逐件处理；各元件 x 仍须满足非递减。
          点「确认换序」才会写入镜组并进入撤销历史；点「取消」或遮罩则<b>不改变原镜组</b>。
        </p>
        <ol className="px-reorder-list">
          {order.map((e, i) => (
            <li key={e.id}>
              <span className={`chip chip-${e.kind}`}>{e.kind === 'lens' ? '透镜' : '光阑'}</span>
              <span className="px-reorder-label">{e.label} <em>x={fmtPx(e.x, 2)}</em></span>
              <button className="mini" disabled={i === 0} onClick={() => move(i, -1)} aria-label="上移">↑</button>
              <button className="mini" disabled={i === order.length - 1} onClick={() => move(i, 1)} aria-label="下移">↓</button>
            </li>
          ))}
        </ol>
        <div className="btn-row px-modal-actions">
          <button onClick={onCancel}>取消</button>
          <button className="primary" onClick={() => onConfirm(order.map((e) => e.id))}>确认换序</button>
        </div>
      </div>
    </div>
  );
}
