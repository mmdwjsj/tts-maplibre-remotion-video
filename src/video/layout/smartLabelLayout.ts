/**
 * 智能府级标签（两阶段）共享口径 —— 渲染端 / 类型 / 测试唯一源。
 *
 * 服务端 labels/smart-layout.mjs 算好每个稳定视口的布局，写进 render props；
 * 这里只负责：规整开关、按当前帧视口挑最接近的那份布局、把经纬度锚点
 * 投影成屏幕中心。绝不在这里重新搜索位置，保证逐帧确定性与预览/成片同源。
 *
 * 铁律：字号固定，隐藏的列不进矩形，片尾隐藏数值时只剩两位编号，
 * 找不到完全容纳的位置时按「府外面积最小」受控溢出并如实记录。
 */

/** 与服务端 TTF 度量用的是同一份字体（public/fonts/Kanit-Bold.ttf）。 */
export const SMART_FONT_FAMILY = 'Kanit';
export const SMART_FONT_WEIGHT = 700;

export type SmartLabelLine = {
  key: string;
  text: string;
  fontSize: number;
  /** 该行真实字形宽度（未含 padX）。 */
  width: number;
  /** 基线相对矩形顶部。 */
  baseline: number;
};

export type SmartLabelItem = {
  id: string;
  provinceId: string;
  rank: number;
  text: string;
  /** 计算时视口里的矩形中心；渲染端只取 geoAnchor 重新投影。 */
  x: number;
  y: number;
  width: number;
  height: number;
  /** 弧度；本轮默认 0，接口已预留倾斜。 */
  angle: number;
  geoAnchor: [number, number] | null;
  mode: 'inside' | 'overflow' | 'manual';
  outsideArea: number;
  overflowRatio: number;
  clearanceOk: boolean;
  cornersInside: boolean;
  warnings: string[];
  shiftPx: number;
  lines: SmartLabelLine[];
};

export type SmartLabelStage = {
  items: SmartLabelItem[];
  stats: {
    count: number;
    inside: number;
    overflow: number;
    needsManual: number;
    collisions: number;
    maxShiftPx: number;
    maxOutsideArea: number;
    fontSizeSet: number[];
  };
};

export type SmartLabelViewport = {
  key: string;
  scale: number;
  translate: [number, number];
  solo: SmartLabelStage;
  finale: SmartLabelStage;
};

export type SmartLabelLayout = {
  font: {family: string; weight: number};
  config: {
    clearance: number;
    minGap: number;
    maxOverflowRatio: number;
    angles: number[];
  };
  viewports: SmartLabelViewport[];
  stats: Record<string, unknown>;
};

/** 字段缺席 / 非布尔一律 false：不勾就是原来的落位，逐帧不变。 */
export const normalizeSmartLabels = (raw: unknown): boolean =>
  typeof raw === 'boolean' ? raw : false;

/** 把服务端下发的布局做一次防御性规整，脏数据一律回落到「不启用」。 */
export const normalizeSmartLabelLayout = (raw: unknown): SmartLabelLayout | null => {
  if (!raw || typeof raw !== 'object') return null;
  const layout = raw as Partial<SmartLabelLayout>;
  if (!Array.isArray(layout.viewports) || layout.viewports.length === 0) return null;
  const usable = layout.viewports.filter((viewport) =>
    viewport &&
    Array.isArray(viewport.solo?.items) &&
    Array.isArray(viewport.finale?.items) &&
    Number.isFinite(viewport.scale) &&
    Array.isArray(viewport.translate),
  );
  if (usable.length === 0) return null;
  return {
    font: layout.font ?? {family: SMART_FONT_FAMILY, weight: SMART_FONT_WEIGHT},
    config: layout.config ?? {
      clearance: 4, minGap: 6, maxOverflowRatio: 1, angles: [0],
    },
    viewports: usable,
    stats: layout.stats ?? {},
  };
};

/**
 * 按当前帧 framing 挑最接近的稳定视口。转场插值帧取最近的一份，
 * 文字再按 geoAnchor 逐帧投影，所以镜头移动时读数跟着地图走、不重跑搜索。
 * 与 labels/smart-layout.mjs 的 pickViewport 是同一套口径（测试锁定）。
 */
export const pickSmartViewport = (
  viewports: SmartLabelViewport[],
  framing: {scale?: number; translate?: [number, number]},
): SmartLabelViewport | null => {
  if (!viewports.length) return null;
  const scale = Number(framing?.scale) || 0;
  const tx = framing?.translate?.[0] ?? 0;
  const ty = framing?.translate?.[1] ?? 0;
  let best = viewports[0];
  let bestScore = Infinity;
  for (const viewport of viewports) {
    const vx = viewport.translate?.[0] ?? 0;
    const vy = viewport.translate?.[1] ?? 0;
    const score =
      Math.abs(scale - viewport.scale) * 1000 + Math.hypot(tx - vx, ty - vy);
    if (score < bestScore) {
      bestScore = score;
      best = viewport;
    }
  }
  return best;
};

/** 阶段选择：片尾（frame >= allAt）用 finale，逐个解说说 solo。 */
export const smartStageOf = (
  viewport: SmartLabelViewport,
  inFinale: boolean,
): SmartLabelStage => (inFinale ? viewport.finale : viewport.solo);
