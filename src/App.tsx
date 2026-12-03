import { useEffect, useState } from 'react';
import GeometryApp from './ui/GeometryApp';
import ParaxialApp from './ui/ParaxialApp';

/**
 * 顶层模式路由：
 * - geometry（默认）：原有「分光实验台」精确几何光路（大角度 Snell / 菲涅尔）；
 * - paraxial：新增「近轴镜组」(y,θ) ABCD 教学模型，与精确模式数据独立、模型声明清楚区分。
 * 模式选择持久化到 localStorage；默认几何模式以保证原有入口与集成测试不变。
 */
type LabMode = 'geometry' | 'paraxial';

const MODE_STORAGE_KEY = 'bsl-lab-mode';

function readInitialMode(): LabMode {
  try {
    return window.localStorage.getItem(MODE_STORAGE_KEY) === 'paraxial' ? 'paraxial' : 'geometry';
  } catch {
    return 'geometry';
  }
}

export default function App() {
  const [mode, setMode] = useState<LabMode>(readInitialMode);

  useEffect(() => {
    try {
      window.localStorage.setItem(MODE_STORAGE_KEY, mode);
    } catch {
      // 隐私模式等场景下 localStorage 不可用，仅保留内存状态
    }
  }, [mode]);

  if (mode === 'paraxial') {
    return <ParaxialApp onSwitchGeometry={() => setMode('geometry')} />;
  }
  return <GeometryApp onOpenParaxial={() => setMode('paraxial')} />;
}
