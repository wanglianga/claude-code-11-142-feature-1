/**
 * 最新请求闸门（竞态防护）。
 *
 * 近轴镜组允许设计者快速连续修改中镜/光束：每次修改都会发起一次求值。
 * 求值可能跨宏任务/微任务完成（即使核心计算是同步的，应用也把提交放在异步链上）。
 * 闸门保证：只有**最后一次**请求的结果允许提交到结果表；
 * 携带旧 token 的“旧矩阵/旧求值”即使晚完成，commit 也不会被调用。
 *
 * 与 src/state/useLab.ts 中 experimentKey + cancelled 标志的防护思路一致，
 * 但这里抽象成可单测的纯机制。
 */
export class LatestTokenGate<T> {
  private seq = 0;

  /** 发起新一轮请求，返回本轮 token（单调递增） */
  start(): number {
    this.seq += 1;
    return this.seq;
  }

  /** token 是否仍是最新一轮 */
  isLatest(token: number): boolean {
    return token === this.seq;
  }

  /** 使所有在途请求失效（如卸载/切换草稿）；下一次 start 会得到新 token */
  invalidate(): void {
    this.seq += 1;
  }

  /** 当前最新 token（无请求时为 0） */
  get current(): number {
    return this.seq;
  }

  /**
   * 执行一轮异步生产：produce 完成后，仅当 token 仍最新时调用 commit。
   * 返回本次结果是否被提交。produce 抛错时不提交并向上抛出（由调用方决定提示）。
   */
  async run(
    produce: (token: number) => Promise<T> | T,
    commit: (value: T, token: number) => void,
  ): Promise<boolean> {
    const token = this.start();
    const value = await produce(token);
    if (!this.isLatest(token)) return false;
    commit(value, token);
    return true;
  }
}
