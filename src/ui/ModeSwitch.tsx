/**
 * 模式切换：在“基础精确几何光路（Snell）”与“近轴镜组（y,θ 教学模型）”之间清楚切换。
 * 两种模型相互独立，切换不共享装置数据。
 */
export function ModeSwitch({
  mode,
  onSwitch,
}: {
  mode: 'geometry' | 'paraxial';
  onSwitch: (mode: 'geometry' | 'paraxial') => void;
}) {
  return (
    <div className="mode-switch" role="tablist" aria-label="光路模型切换">
      <button
        type="button"
        role="tab"
        aria-selected={mode === 'geometry'}
        className={mode === 'geometry' ? 'active' : ''}
        onClick={() => onSwitch('geometry')}
        title="大角度 Snell / 菲涅尔精确几何追迹（原有实验台）"
      >
        精确几何光路 · Snell
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={mode === 'paraxial'}
        className={mode === 'paraxial' ? 'active paraxial' : ''}
        onClick={() => onSwitch('paraxial')}
        title="小角近轴 (y,θ) ABCD 教学模型，独立于精确追迹"
      >
        近轴镜组 · y,θ
      </button>
    </div>
  );
}
