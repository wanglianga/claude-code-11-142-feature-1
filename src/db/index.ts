/**
 * IndexedDB 落盘层。
 *
 * 三个对象库：
 * - scenes      ：装置 + 撤销/重做历史；
 * - experiments ：追迹实验，按 sceneId#sceneSignature 内容寻址。
 *   装置一旦变化签名即变，旧分光树保留为“旧实验”，新计算绝不会拼入旧子支；
 * - appmeta     ：当前打开的场景/实验等应用状态。
 *
 * TraceState 自带 frontier（待追支路），因此取消、刷新后可原样恢复并继续同一次追踪。
 */
import type { Scene } from '../engine/devices';
import type { TraceState } from '../engine/tracer';
import type { SchedulePolicy } from '../engine/devices';

const DB_NAME = 'beam-splitting-lab';
const DB_VERSION = 1;

export interface SceneRecord {
  id: string;
  scene: Scene;
  past: Scene[];
  future: Scene[];
  createdAt: number;
  updatedAt: number;
}

export interface ExperimentRecord {
  /** `${sceneId}#${sceneSignature}` */
  key: string;
  sceneId: string;
  sceneName: string;
  sceneSignature: string;
  settings: {
    policy: SchedulePolicy;
    maxEvents: number;
    epsilon: number;
  };
  trace: TraceState;
  createdAt: number;
  updatedAt: number;
}

export interface AppMeta {
  key: 'app';
  currentSceneId: string | null;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('scenes')) {
        db.createObjectStore('scenes', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('experiments')) {
        const store = db.createObjectStore('experiments', { keyPath: 'key' });
        store.createIndex('sceneId', 'sceneId', { unique: false });
      }
      if (!db.objectStoreNames.contains('appmeta')) {
        db.createObjectStore('appmeta', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(
  store: string,
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export async function putSceneRecord(rec: SceneRecord): Promise<void> {
  await tx('scenes', 'readwrite', (s) => s.put(rec));
}

export async function getSceneRecord(id: string): Promise<SceneRecord | undefined> {
  return tx('scenes', 'readonly', (s) => s.get(id) as IDBRequest<SceneRecord | undefined>);
}

export async function listSceneRecords(): Promise<SceneRecord[]> {
  return tx('scenes', 'readonly', (s) => s.getAll() as IDBRequest<SceneRecord[]>);
}

export async function deleteSceneRecord(id: string): Promise<void> {
  await tx('scenes', 'readwrite', (s) => s.delete(id));
  const db = await openDb();
  const exps = await listExperiments();
  const stale = exps.filter((e) => e.sceneId === id);
  await Promise.all(stale.map((e) => deleteExperiment(e.key)));
  void db;
}

export function experimentKey(sceneId: string, signature: string): string {
  return `${sceneId}#${signature}`;
}

export async function putExperiment(rec: ExperimentRecord): Promise<void> {
  await tx('experiments', 'readwrite', (s) => s.put(rec));
}

export async function getExperiment(key: string): Promise<ExperimentRecord | undefined> {
  return tx('experiments', 'readonly', (s) => s.get(key) as IDBRequest<ExperimentRecord | undefined>);
}

export async function listExperiments(): Promise<ExperimentRecord[]> {
  return tx('experiments', 'readonly', (s) => s.getAll() as IDBRequest<ExperimentRecord[]>);
}

export async function listExperimentsOfScene(sceneId: string): Promise<ExperimentRecord[]> {
  const db = await openDb();
  return new Promise<ExperimentRecord[]>((resolve, reject) => {
    const t = db.transaction('experiments', 'readonly');
    const idx = t.objectStore('experiments').index('sceneId');
    const req = idx.getAll(sceneId) as IDBRequest<ExperimentRecord[]>;
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteExperiment(key: string): Promise<void> {
  await tx('experiments', 'readwrite', (s) => s.delete(key));
}

export async function getAppMeta(): Promise<AppMeta> {
  const meta = await tx('appmeta', 'readonly', (s) => s.get('app') as IDBRequest<AppMeta | undefined>);
  return meta ?? { key: 'app', currentSceneId: null };
}

export async function putAppMeta(meta: AppMeta): Promise<void> {
  await tx('appmeta', 'readwrite', (s) => s.put(meta));
}

/** 调试/维护：清空全部本地数据 */
export async function wipeAll(): Promise<void> {
  const db = await openDb();
  await Promise.all(
    ['scenes', 'experiments', 'appmeta'].map(
      (name) =>
        new Promise<void>((resolve, reject) => {
          const t = db.transaction(name, 'readwrite');
          const req = t.objectStore(name).clear();
          req.onsuccess = () => resolve();
          req.onerror = () => reject(req.error);
        }),
    ),
  );
}
