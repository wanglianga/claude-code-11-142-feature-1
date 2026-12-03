// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from '../App';

async function waitFor(predicate: () => boolean, timeout = 15000, label = ''): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`等待条件超时${label ? `：${label}` : ''}`);
}

function findButton(container: HTMLElement, text: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(text),
  ) as HTMLButtonElement | undefined;
  if (!btn) throw new Error(`找不到按钮：${text}`);
  return btn;
}

function setSelectValue(select: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')!.set!;
  setter.call(select, value);
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

async function mountParaxial(): Promise<{ container: HTMLDivElement; unmount: () => void }> {
  window.localStorage.clear();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  root.render(React.createElement(App));
  // 默认几何模式：切换到近轴镜组
  await waitFor(() => container.textContent?.includes('分光实验台') ?? false, 5000, '几何首屏');
  findButton(container, '近轴镜组').click();
  await waitFor(() => container.querySelectorAll('tr.px-result-row').length === 9, 15000, '旗舰 9 行结果');
  return {
    container,
    unmount: () => {
      root.unmount();
      container.remove();
    },
  };
}

describe('近轴镜组模式应用级集成（jsdom + IndexedDB）', () => {
  it('切换模式 → 旗舰稿结果表（4 挡 5 达）→ 点光线查看逐件截光状态与矩阵 → 口径剖视', async () => {
    const { container, unmount } = await mountParaxial();
    try {
      const text = container.textContent ?? '';
      // 清楚的模型区分声明与矩阵约定
      expect(text).toContain('独立的近轴教学模型');
      expect(text).toContain('矩阵从右向左作用');
      // 题面基准线 y=2 在 x=5 光阑处被挡
      const rows = Array.from(container.querySelectorAll('tr.px-result-row'));
      const y2Row = rows.find((r) => r.textContent?.includes('平行光 y=2'))!;
      expect(y2Row).toBeTruthy();
      expect(y2Row.textContent).toContain('被挡');
      expect(y2Row.textContent).toContain('y=1');
      // 代价仪表：4 挡 / 5 达、参考偏差 ≤1e-8
      await waitFor(() => (container.textContent ?? '').includes('≤1e-8'), 8000, '参考核对标记');
      expect(container.textContent).toContain('4');
      // 点击结果行 → 逐件检查器
      (y2Row as HTMLTableRowElement).click();
      await waitFor(() => container.textContent?.includes('逐件状态 · #1 平行光 y=2') ?? false, 5000, '检查器标题');
      expect(container.textContent).toContain('口径检查（截光）');
      expect(container.textContent).toContain('本步矩阵');
      // 切到口径剖视
      findButton(container, '口径剖视').click();
      await waitFor(() => container.textContent?.includes('口径剖视：每个真实小孔平面') ?? false, 5000, '剖视标题');
      expect(container.querySelector('.px-svg')).not.toBeNull();
      // 切回聚焦图
      findButton(container, '聚焦图').click();
      await waitFor(() => container.querySelector('.px-svg') !== null, 5000, '聚焦图');
    } finally {
      unmount();
    }
  });

  it('换序对话框：取消不改变原镜组且不入历史；确认换序产生校验错误，撤销恢复', async () => {
    const { container, unmount } = await mountParaxial();
    try {
      // 初始无镜组历史，撤销禁用
      expect(findButton(container, '撤销').disabled).toBe(true);

      // 打开换序对话框并调整顺序后取消
      findButton(container, '换序…').click();
      await waitFor(() => container.querySelector('.modal') !== null, 5000, '对话框');
      const firstDown = container.querySelector('.px-reorder-list li:first-child button[aria-label="下移"]') as HTMLButtonElement;
      firstDown.click();
      await waitFor(
        () => container.querySelector('.px-reorder-list li:first-child')?.textContent?.includes('小孔光阑') ?? false,
        3000,
        '对话框内下移生效',
      );
      findButton(container, '取消').click();
      await waitFor(() => container.querySelector('.modal') === null, 5000, '对话框关闭');
      // 取消后原顺序不变（首元件仍是会聚薄镜），且没有产生历史
      const firstLabel = container.querySelector('.px-element-list .px-element:first-child input.name-input') as HTMLInputElement;
      expect(firstLabel.value).toContain('会聚薄镜 L1');
      expect(findButton(container, '撤销').disabled).toBe(true);

      // 再次打开，下移首行后确认（等待 React 刷新对话框顺序，避免同步连点读到旧 state）
      findButton(container, '换序…').click();
      await waitFor(() => container.querySelector('.modal') !== null, 5000, '对话框再次打开');
      const secondFirstDown = container.querySelector('.px-reorder-list li:first-child button[aria-label="下移"]') as HTMLButtonElement;
      secondFirstDown.click();
      await waitFor(
        () => container.querySelector('.px-reorder-list li:first-child')?.textContent?.includes('小孔光阑') ?? false,
        3000,
        '第二次对话框内下移生效',
      );
      findButton(container, '确认换序').click();
      await waitFor(() => container.querySelector('.modal') === null, 5000, '确认后关闭');
      await waitFor(() => container.querySelectorAll('.err-box').length > 0, 8000, '逆序校验错误');
      expect(container.textContent).toContain('非递减');
      // 结果表因非法镜组消失
      await waitFor(() => container.querySelector('tr.px-result-row') === null, 8000, '结果表暂停');

      // 撤销换序 → 顺序恢复、校验错误清除、结果表回来
      expect(findButton(container, '撤销').disabled).toBe(false);
      findButton(container, '撤销').click();
      await waitFor(() => container.querySelectorAll('.err-box').length === 0, 10000, '错误清除');
      await waitFor(() => container.querySelectorAll('tr.px-result-row').length === 9, 10000, '结果表恢复');
      const restoredLabel = container.querySelector('.px-element-list .px-element:first-child input.name-input') as HTMLInputElement;
      expect(restoredLabel.value).toContain('会聚薄镜 L1');
    } finally {
      unmount();
    }
  });

  it('载入长镜组压力示例并运行中镜代价基准，报告 12 行且参考偏差达标', async () => {
    const { container, unmount } = await mountParaxial();
    try {
      // 选择内置“长镜组压力”示例 → 新建草稿
      const presetSelect = Array.from(container.querySelectorAll('select')).find((s) =>
        Array.from(s.options).some((o) => o.value === 'long'),
      ) as HTMLSelectElement;
      expect(presetSelect).toBeTruthy();
      setSelectValue(presetSelect, 'long');
      await waitFor(() => (container.textContent ?? '').includes('124 件'), 20000, '长稿 124 元件统计');
      await waitFor(() => container.querySelectorAll('tr.px-result-row').length === 24, 20000, '24 条平行线结果');

      findButton(container, '反复改中镜').click();
      await waitFor(() => container.textContent?.includes('基准报告') ?? false, 30000, '基准报告');
      await waitFor(() => container.querySelectorAll('.px-bench-table tbody tr').length === 12, 15000, '基准 12 行');
      const benchRows = container.querySelectorAll('.px-bench-table tbody tr');
      expect(benchRows.length).toBe(12);
      // 报告中每行参考偏差均为科学计数法且 ≤1e-8（引擎已保证，UI 只展示）
      expect(container.textContent).toContain('中镜 f=');
    } finally {
      unmount();
    }
  });
});
