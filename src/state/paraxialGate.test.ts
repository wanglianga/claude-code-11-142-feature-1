import { describe, expect, it } from 'vitest';
import { LatestTokenGate } from './paraxialGate';

/** 可控 deferred，模拟跨异步完成的旧求值 */
function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('LatestTokenGate 异步旧矩阵不得回写当前表', () => {
  it('后发起的请求先/后完成都只提交最新一轮', async () => {
    const gate = new LatestTokenGate<number>();
    const commits: number[] = [];

    const d1 = deferred<number>();
    const p1 = gate.run(() => d1.promise, (v) => commits.push(v));
    const d2 = deferred<number>();
    const p2 = gate.run(() => d2.promise, (v) => commits.push(v));

    // 旧请求先完成：token 已过期，不得提交
    d1.resolve(1);
    await p1;
    expect(commits).toEqual([]);

    // 新请求完成：提交
    d2.resolve(2);
    await p2;
    expect(commits).toEqual([2]);
  });

  it('最新请求先完成时正常提交；之后旧请求完成仍被丢弃', async () => {
    const gate = new LatestTokenGate<string>();
    const commits: string[] = [];
    const d1 = deferred<string>();
    const p1 = gate.run(() => d1.promise, (v) => commits.push(v));
    const d2 = deferred<string>();
    const p2 = gate.run(() => d2.promise, (v) => commits.push(v));

    d2.resolve('current');
    await p2;
    expect(commits).toEqual(['current']);

    d1.resolve('stale');
    await p1;
    expect(commits).toEqual(['current']);
  });

  it('invalidate 使在途请求全部失效', async () => {
    const gate = new LatestTokenGate<number>();
    const commits: number[] = [];
    const d = deferred<number>();
    const p = gate.run(() => d.promise, (v) => commits.push(v));
    gate.invalidate();
    d.resolve(7);
    await p;
    expect(commits).toEqual([]);
    // 新一轮可正常提交
    const p2 = gate.run(() => 9, (v) => commits.push(v));
    await p2;
    expect(commits).toEqual([9]);
  });

  it('同步生产函数也经过 token 检查（快速连续两次只提交第二次）', async () => {
    const gate = new LatestTokenGate<number>();
    const commits: number[] = [];
    const t1 = gate.start();
    const t2 = gate.start();
    expect(gate.isLatest(t1)).toBe(false);
    expect(gate.isLatest(t2)).toBe(true);
    // 模拟第一次求值晚提交
    if (gate.isLatest(t1)) commits.push(1);
    const committed = await gate.run(() => 3, (v) => commits.push(v));
    expect(committed).toBe(true);
    expect(commits).toEqual([3]);
  });
});
