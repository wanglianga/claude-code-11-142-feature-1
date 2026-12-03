/**
 * 近轴镜组模式的应用状态中枢（与 useLab 的几何实验台相互独立）。
 *
 * 三条独立状态线（题面要求“镜组稿、入射束以及结果表独立保存”）：
 * - record.group：有序元件表 / 终屏 / 名称，带撤销重做栈；改元件走历史；
 * - record.beam：有限组入射 (y,θ) 与入射平面，编辑光束**不改元件**、不进镜组历史；
 * - result：最近一次提交的求值结果表（含逐线状态），由 LatestTokenGate 防护竞态——
 *   快速连续修改时，旧请求的异步结果即使晚完成也不得回写当前表。
 *
 * 持久化：镜组稿与入射束存 IndexedDB `paraxial` 库；结果表按内容签名存 `paraxialResults`
 * 仅作缓存与“独立保存”，每次挂载/变更都**重新求值**；导入文件同样只载入元件与光束后重算。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  blankParaxialDraft,
  buildLongGroup,
  flagshipStopPreset,
  paraxialSignature,
  evaluateParaxial,
  benchmarkMiddleLens,
  PARAXIAL_PRESETS,
  type PxBeam,
  type PxElement,
  type PxGroup,
  type PxEvaluation,
} from '../engine/paraxial';
import type { ParaxialBundle } from '../engine/paraxialExport';
import {
  deleteParaxialDraft,
  getParaxialDraft,
  getParaxialMeta,
  getParaxialResult,
  listParaxialDrafts,
  putParaxialDraft,
  putParaxialMeta,
  putParaxialResult,
  type ParaxialDraftRecord,
} from '../db';
import { newId } from '../engine/devices';
import { LatestTokenGate } from './paraxialGate';

export type ParaxialView = 'focus' | 'aperture';
export type ComputeState = 'computing' | 'ready' | 'invalid';

export interface PxCostTick {
  key: number;
  at: number;
  prepMs: number;
  evalMs: number;
  composes: number;
  matrixApplies: number;
  apertureAccesses: number;
  blocked: number;
  reached: number;
}

function seedRecord(): ParaxialDraftRecord {
  const p = flagshipStopPreset();
  const id = newId('pxd');
  return {
    id,
    group: { ...p.group, id },
    beam: p.beam,
    past: [],
    future: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

export function useParaxialLab() {
  const [ready, setReady] = useState(false);
  const [records, setRecords] = useState<ParaxialDraftRecord[]>([]);
  const [record, setRecord] = useState<ParaxialDraftRecord | null>(null);
  const [result, setResult] = useState<PxEvaluation | null>(null);
  const [computeState, setComputeState] = useState<ComputeState>('computing');
  const [selectedRayId, setSelectedRayId] = useState<string | null>(null);
  const [view, setView] = useState<ParaxialView>('focus');
  const [costHistory, setCostHistory] = useState<PxCostTick[]>([]);
  const [benchmark, setBenchmark] = useState<ReturnType<typeof benchmarkMiddleLens> | null>(null);
  const [benchmarkRunning, setBenchmarkRunning] = useState(false);
  const costKeyRef = useRef(0);
  const gateRef = useRef<LatestTokenGate<PxEvaluation> | null>(null);
  if (!gateRef.current) gateRef.current = new LatestTokenGate<PxEvaluation>();

  const group = record?.group ?? null;
  const beam = record?.beam ?? null;
  const signature = useMemo(
    () => (record ? paraxialSignature(record.group, record.beam) : null),
    [record],
  );

  // 初始加载：草稿列表 + 当前草稿；无草稿则种子旗舰稿
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const drafts = await listParaxialDrafts();
      const meta = await getParaxialMeta();
      let rec = drafts.find((d) => d.id === meta.currentDraftId) ?? drafts[0] ?? null;
      if (!rec) {
        rec = seedRecord();
        await putParaxialDraft(rec);
        await putParaxialMeta({ key: 'paraxial-meta', currentDraftId: rec.id });
      } else {
        // 水合与当前内容签名一致的独立结果表（仅用于首屏即时显示，随后必重新求值）
        const saved = await getParaxialResult(rec.id);
        if (saved && saved.signature === paraxialSignature(rec.group, rec.beam)) {
          setResult(saved.result);
        }
      }
      if (cancelled) return;
      setRecords(drafts.length > 0 ? drafts : [rec]);
      setRecord(rec);
      setReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 草稿落盘 + 同步列表
  useEffect(() => {
    if (!record) return;
    void putParaxialDraft(record);
    setRecords((prev) => {
      const idx = prev.findIndex((r) => r.id === record.id);
      const next = [...prev];
      if (idx >= 0) next[idx] = record;
      else next.push(record);
      return next;
    });
  }, [record]);

  // 当前草稿 id 写入 meta
  useEffect(() => {
    if (record) void putParaxialMeta({ key: 'paraxial-meta', currentDraftId: record.id });
  }, [record?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * 变更驱动的异步求值：record 任意变化（元件或光束）都重算。
   * 用宏任务让出合并窗口，再经 LatestTokenGate 提交；旧 token 的结果绝不回写。
   */
  useEffect(() => {
    if (!ready || !record) return;
    const gate = gateRef.current!;
    const draftId = record.id;
    const g = record.group;
    const b = record.beam;
    setComputeState('computing');
    const timer = window.setTimeout(() => {
      void gate.run(
        () => evaluateParaxial(g, b, { verify: true }),
        (ev) => {
          // gate 已保证 token 最新；record 切换时旧 effect 的定时器会被 cleanup 清除，
          // 此处提交的必然是当前草稿的求值结果（旧矩阵不得回写当前表）
          setResult(ev);
          setComputeState(ev.ok ? 'ready' : 'invalid');
          if (ev.ok) {
            costKeyRef.current += 1;
            const tick: PxCostTick = {
              key: costKeyRef.current,
              at: Date.now(),
              prepMs: ev.stats.prep.prepMs,
              evalMs: ev.stats.evalMs,
              composes: ev.stats.prep.composes,
              matrixApplies: ev.stats.totalOps.matrixApplies,
              apertureAccesses: ev.stats.totalOps.apertureAccesses,
              blocked: ev.stats.blockedCount,
              reached: ev.stats.reachedCount,
            };
            setCostHistory((h) => [...h.slice(-19), tick]);
            void putParaxialResult({ draftId, signature: paraxialSignature(g, b), result: ev, updatedAt: Date.now() });
          }
        },
      );
    }, 0);
    return () => window.clearTimeout(timer);
  }, [record, ready]);

  // ---------------- 镜组稿编辑（入撤销栈） ----------------

  const mutateGroup = useCallback((updater: (g: PxGroup) => PxGroup) => {
    setRecord((prev) => {
      if (!prev) return prev;
      const nextGroup = updater(structuredClone(prev.group));
      return {
        ...prev,
        group: nextGroup,
        past: [...prev.past, prev.group].slice(-50),
        future: [],
        updatedAt: Date.now(),
      };
    });
  }, []);

  const undoGroup = useCallback(() => {
    setRecord((prev) => {
      if (!prev || prev.past.length === 0) return prev;
      const past = [...prev.past];
      const previous = past.pop()!;
      return {
        ...prev,
        group: previous,
        past,
        future: [prev.group, ...prev.future].slice(0, 50),
        updatedAt: Date.now(),
      };
    });
  }, []);

  const redoGroup = useCallback(() => {
    setRecord((prev) => {
      if (!prev || prev.future.length === 0) return prev;
      const future = [...prev.future];
      const nextGroup = future.shift()!;
      return {
        ...prev,
        group: nextGroup,
        past: [...prev.past, prev.group].slice(-50),
        future,
        updatedAt: Date.now(),
      };
    });
  }, []);

  const updateElement = useCallback(
    (id: string, patch: Partial<PxElement>) => {
      mutateGroup((g) => ({
        ...g,
        elements: g.elements.map((e) => (e.id === id ? ({ ...e, ...patch } as PxElement) : e)),
      }));
    },
    [mutateGroup],
  );

  const addElement = useCallback(
    (kind: 'lens' | 'stop') => {
      mutateGroup((g) => {
        const x = g.elements.length > 0 ? g.elements[g.elements.length - 1].x : 0;
        const n = g.elements.filter((e) => e.kind === kind).length + 1;
        const el: PxElement =
          kind === 'lens'
            ? { id: newId('pxe'), kind, label: `薄镜 L${n}`, x, f: 20, r: null }
            : { id: newId('pxe'), kind, label: `光阑 A${n}`, x, f: null, r: 0.5 };
        return { ...g, elements: [...g.elements, el] };
      });
    },
    [mutateGroup],
  );

  const removeElement = useCallback(
    (id: string) => {
      mutateGroup((g) => ({ ...g, elements: g.elements.filter((e) => e.id !== id) }));
    },
    [mutateGroup],
  );

  /** 行内上移/下移：交换保存顺序（同位元件的处理顺序因此改变），一次点击一条历史 */
  const moveElement = useCallback(
    (id: string, dir: -1 | 1) => {
      mutateGroup((g) => {
        const idx = g.elements.findIndex((e) => e.id === id);
        const j = idx + dir;
        if (idx < 0 || j < 0 || j >= g.elements.length) return g;
        const elements = [...g.elements];
        [elements[idx], elements[j]] = [elements[j], elements[idx]];
        return { ...g, elements };
      });
    },
    [mutateGroup],
  );

  /** 换序对话框“确认”：按给定 id 顺序整体重排，作为一条历史；“取消”则不调用本函数 */
  const commitReorder = useCallback(
    (orderedIds: string[]) => {
      mutateGroup((g) => {
        const byId = new Map(g.elements.map((e) => [e.id, e]));
        const reordered = orderedIds.map((id) => byId.get(id)).filter((e): e is PxElement => Boolean(e));
        // 防御：若顺序表遗漏/多出，保持原表追加，绝不丢元件
        for (const e of g.elements) if (!orderedIds.includes(e.id)) reordered.push(e);
        return { ...g, elements: reordered };
      });
    },
    [mutateGroup],
  );

  // ---------------- 入射束编辑（独立于元件） ----------------

  const mutateBeam = useCallback((updater: (b: PxBeam) => PxBeam) => {
    setRecord((prev) => (prev ? { ...prev, beam: updater(structuredClone(prev.beam)), updatedAt: Date.now() } : prev));
  }, []);

  const updateRay = useCallback(
    (id: string, patch: Partial<PxBeam['rays'][number]>) => {
      mutateBeam((b) => ({ ...b, rays: b.rays.map((r) => (r.id === id ? { ...r, ...patch } : r)) }));
    },
    [mutateBeam],
  );

  const addRay = useCallback(() => {
    mutateBeam((b) => ({
      ...b,
      rays: [
        ...b.rays,
        { id: newId('ray'), label: `光线 ${b.rays.length + 1}`, y: 1, theta: 0 },
      ],
    }));
  }, [mutateBeam]);

  const removeRay = useCallback(
    (id: string) => {
      mutateBeam((b) => ({ ...b, rays: b.rays.filter((r) => r.id !== id) }));
    },
    [mutateBeam],
  );

  const fillParallelBeam = useCallback(
    (count: number, yMax: number) => {
      mutateBeam((b) => ({
        ...b,
        rays: Array.from({ length: count }, (_, i) => {
          const y = count === 1 ? 0 : -yMax + (2 * yMax * i) / (count - 1);
          return { id: newId('ray'), label: `平行光 y=${y.toFixed(2)}`, y: Math.round(y * 1e6) / 1e6, theta: 0 };
        }),
      }));
    },
    [mutateBeam],
  );

  const setInputX = useCallback(
    (inputX: number) => mutateBeam((b) => ({ ...b, inputX })),
    [mutateBeam],
  );

  const setScreenX = useCallback(
    (screenX: number) => mutateGroup((g) => ({ ...g, screenX })),
    [mutateGroup],
  );

  const renameGroup = useCallback(
    (name: string) => mutateGroup((g) => ({ ...g, name })),
    [mutateGroup],
  );

  // ---------------- 草稿/示例/导入管理 ----------------

  const openDraft = useCallback(async (id: string) => {
    const rec = await getParaxialDraft(id);
    if (!rec) return;
    gateRef.current?.invalidate();
    setResult(null);
    setSelectedRayId(null);
    setComputeState('computing');
    const saved = await getParaxialResult(rec.id);
    if (saved && saved.signature === paraxialSignature(rec.group, rec.beam)) setResult(saved.result);
    setRecord(rec);
  }, []);

  const createDraftFrom = useCallback((g: PxGroup, b: PxBeam): ParaxialDraftRecord => {
    const id = newId('pxd');
    const rec: ParaxialDraftRecord = {
      id,
      group: { ...structuredClone(g), id },
      beam: structuredClone(b),
      past: [],
      future: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    void putParaxialDraft(rec);
    void putParaxialMeta({ key: 'paraxial-meta', currentDraftId: id });
    setRecords((prev) => [...prev, rec]);
    gateRef.current?.invalidate();
    setResult(null);
    setSelectedRayId(null);
    setRecord(rec);
    return rec;
  }, []);

  const createFromPreset = useCallback(
    (key: string) => {
      const def = PARAXIAL_PRESETS.find((p) => p.key === key);
      if (!def) return;
      const { group: g, beam: b } = def.build();
      createDraftFrom(g, b);
    },
    [createDraftFrom],
  );

  const createBlank = useCallback(() => {
    const { group: g, beam: b } = blankParaxialDraft();
    createDraftFrom(g, b);
  }, [createDraftFrom]);

  /** 生成可调规模的长镜组压力草稿（多无限镜 + 少数有限光阑 + 多条平行线） */
  const createStressDraft = useCallback(
    (lenses: number, rays: number) => {
      const { group: g, beam: b } = buildLongGroup({
        lenses: Math.max(4, Math.min(2000, Math.round(lenses))),
        stops: 4,
        rays: Math.max(1, Math.min(256, Math.round(rays))),
      });
      createDraftFrom(g, b);
    },
    [createDraftFrom],
  );

  const importBundle = useCallback(
    (bundle: ParaxialBundle): string => {
      const rec = createDraftFrom(bundle.group, bundle.beam);
      // 导入稿改名标注；求值由 record 变更效应重新执行（不使用 bundle.result 旧坐标）
      const renamed: ParaxialDraftRecord = {
        ...rec,
        group: { ...rec.group, name: `${bundle.group.name}（导入）` },
      };
      setRecord(renamed);
      return renamed.id;
    },
    [createDraftFrom],
  );

  const removeDraft = useCallback(
    async (id: string) => {
      await deleteParaxialDraft(id);
      const remain = await listParaxialDrafts();
      setRecords(remain);
      if (record?.id === id) {
        const fallback = remain[0] ?? null;
        if (fallback) {
          setRecord(fallback);
        } else {
          const seeded = seedRecord();
          await putParaxialDraft(seeded);
          setRecords([seeded]);
          setRecord(seeded);
        }
        setResult(null);
        setSelectedRayId(null);
      }
    },
    [record],
  );

  const runBenchmark = useCallback(() => {
    if (!record || benchmarkRunning) return;
    const g = record.group;
    const b = record.beam;
    setBenchmarkRunning(true);
    // 让出一帧让按钮状态渲染；基准本身是同步确定性计算
    window.setTimeout(() => {
      try {
        setBenchmark(benchmarkMiddleLens(g, b, 12));
      } finally {
        setBenchmarkRunning(false);
      }
    }, 30);
  }, [record, benchmarkRunning]);

  const selectedRayIndex = useMemo(() => {
    if (!beam || !selectedRayId) return null;
    const idx = beam.rays.findIndex((r) => r.id === selectedRayId);
    return idx >= 0 ? idx : null;
  }, [beam, selectedRayId]);

  return {
    ready,
    records,
    record,
    group,
    beam,
    signature,
    result,
    computeState,
    selectedRayId,
    selectedRayIndex,
    view,
    costHistory,
    benchmark,
    benchmarkRunning,
    actions: {
      setSelectedRayId,
      setView,
      undoGroup,
      redoGroup,
      updateElement,
      addElement,
      removeElement,
      moveElement,
      commitReorder,
      updateRay,
      addRay,
      removeRay,
      fillParallelBeam,
      setInputX,
      setScreenX,
      renameGroup,
      openDraft,
      createFromPreset,
      createBlank,
      createStressDraft,
      importBundle,
      removeDraft,
      runBenchmark,
    },
  };
}

export type ParaxialLabApi = ReturnType<typeof useParaxialLab>;
