/**
 * 4 分运镜（quad camera）。
 *
 * 项目里「四分区」这个名字已经被平台 UI 安全区占用（上 / 下 / 左 / 右
 * 四个压暗分区），所以本功能一律叫「4 分运镜」。它把泰国地图按用户示意图
 * 的四种颜色（橙 = 北部、绿 = 东北部、红 = 中部、灰 = 南部）划成四个地理
 * 分区，解说逐个排名府时镜头落到该府所在分区；开头与片尾仍是整张全图。
 *
 * 纯函数模块：不读文件、不持有状态。服务端（web-server.mjs 动态 import）、
 * Remotion 渲染端、单元测试三处共用同一份几何与分区规则。
 */

import {geoMercator} from 'd3-geo';
import type {FramingRect, FramingViewport} from './resolveViewport.ts';
import {createProjection, scaleToZoom} from './resolveViewport.ts';

/* -------------------------------------------------------------------------- *
 * 1. 分区归属（按示意图的四种颜色，77 府全覆盖）
 * -------------------------------------------------------------------------- */

export type QuadZoneId = 'north' | 'northeast' | 'central' | 'south';

/** 数组顺序同时是 4 个框在请求 / 预览里的固定顺序。 */
export const QUAD_ZONE_IDS: QuadZoneId[] = [
  'north',
  'northeast',
  'central',
  'south',
];

export const QUAD_ZONE_LABELS: Record<QuadZoneId, string> = {
  north: '北部',
  northeast: '东北部',
  central: '中部',
  south: '南部',
};

/**
 * 府 → 分区。由示意图逐像素颜色采样 + 77 府多边形内多点投票还原，
 * 边界府（如信武里、巴蜀）按图中颜色占优的一侧归属。
 *
 * 北部 / 橙 20，东北部 / 绿 25，中部 / 红 18，南部 / 灰 14（合计 77）。
 * 春武里 / 罗勇位于东北部与中部取景框的交叉带、那空那育位于中部北缘，
 * 三府均由用户确认固定归入中部（TH-26 于 2026-12-06 由东北部改归中部）。
 */
export const PROVINCE_ZONES: Record<string, QuadZoneId> = {
  // 北部 · 橙
  'TH-18': 'north',
  'TH-50': 'north',
  'TH-57': 'north',
  'TH-62': 'north',
  'TH-52': 'north',
  'TH-51': 'north',
  'TH-16': 'north',
  'TH-58': 'north',
  'TH-60': 'north',
  'TH-55': 'north',
  'TH-56': 'north',
  'TH-67': 'north',
  'TH-66': 'north',
  'TH-65': 'north',
  'TH-54': 'north',
  'TH-17': 'north',
  'TH-64': 'north',
  'TH-63': 'north',
  'TH-61': 'north',
  'TH-53': 'north',
  // 东北部 · 绿
  'TH-37': 'northeast',
  'TH-38': 'northeast',
  'TH-31': 'northeast',
  'TH-24': 'northeast',
  'TH-36': 'northeast',
  'TH-22': 'northeast',
  'TH-46': 'northeast',
  'TH-40': 'northeast',
  'TH-42': 'northeast',
  'TH-44': 'northeast',
  'TH-49': 'northeast',
  'TH-48': 'northeast',
  'TH-30': 'northeast',
  'TH-39': 'northeast',
  'TH-43': 'northeast',
  'TH-25': 'northeast',
  'TH-45': 'northeast',
  'TH-27': 'northeast',
  'TH-47': 'northeast',
  'TH-33': 'northeast',
  'TH-32': 'northeast',
  'TH-23': 'northeast',
  'TH-34': 'northeast',
  'TH-41': 'northeast',
  'TH-35': 'northeast',
  // 中部 · 红
  'TH-15': 'central',
  'TH-10': 'central',
  'TH-71': 'central',
  'TH-73': 'central',
  'TH-12': 'central',
  'TH-13': 'central',
  'TH-76': 'central',
  'TH-14': 'central',
  'TH-77': 'central',
  'TH-70': 'central',
  'TH-11': 'central',
  'TH-74': 'central',
  'TH-75': 'central',
  'TH-19': 'central',
  'TH-72': 'central',
  // 东北/中部取景框交叉带与中部北缘，用户确认固定归中部。
  'TH-20': 'central', // 春武里 Chon Buri
  'TH-21': 'central', // 罗勇 Rayong
  'TH-26': 'central', // 那空那育 Nakhon Nayok（2026-12-06 由东北部改归中部）
  // 南部 · 灰
  'TH-86': 'south',
  'TH-81': 'south',
  'TH-80': 'south',
  'TH-96': 'south',
  'TH-94': 'south',
  'TH-82': 'south',
  'TH-93': 'south',
  'TH-83': 'south',
  'TH-85': 'south',
  'TH-91': 'south',
  'TH-90': 'south',
  'TH-84': 'south',
  'TH-92': 'south',
  'TH-95': 'south',
};

export const zoneOfProvince = (id: unknown): QuadZoneId | null => {
  const key = String(id ?? '').trim().toUpperCase();
  return PROVINCE_ZONES[key] ?? null;
};

/* -------------------------------------------------------------------------- *
 * 2. 分区比例（宽 : 长）
 * -------------------------------------------------------------------------- */

export const DEFAULT_ZONE_RATIO = '9:15';

export type ResolvedZoneRatio = {
  width: number;
  height: number;
  /** width / height */
  ratio: number;
} | null;

/**
 * 合法：`9:15`、`3:5`、`0.6:1` 这类两个正数的比例。
 * 非法（0:0、负数、分母 0、非数字、格式不对）一律返回 null ——
 * null 表示解除比例锁定，框的长宽可以随意调整。
 */
export const parseZoneRatio = (raw: unknown): ResolvedZoneRatio => {
  const match = /^([+-]?\d*\.?\d+)\s*[:：]\s*([+-]?\d*\.?\d+)$/.exec(
    String(raw ?? '').trim(),
  );
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  if (width <= 0 || height <= 0) return null;
  return {width, height, ratio: width / height};
};

/* -------------------------------------------------------------------------- *
 * 3. 四个虚线框
 * -------------------------------------------------------------------------- */

export type ZoneRect = FramingRect;
/** 防止框被拖成 0 宽 / 0 高（会导致缩放除零）。 */
export const MIN_ZONE_SIZE = 40;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), max);

const centerOf = (rect: ZoneRect): [number, number] => [
  (rect.x0 + rect.x1) / 2,
  (rect.y0 + rect.y1) / 2,
];

/** 保持中心不变，把框收敛到设定比例（宁可略微放大，不丢失原覆盖范围）。 */
export const applyRatioToRect = (
  rect: ZoneRect,
  ratio: ResolvedZoneRatio,
): ZoneRect => {
  if (!ratio) return rect;
  const width = Math.max(rect.x1 - rect.x0, MIN_ZONE_SIZE);
  const height = Math.max(rect.y1 - rect.y0, MIN_ZONE_SIZE);
  const newWidth = Math.max(width, height * ratio.ratio);
  const newHeight = newWidth / ratio.ratio;
  const [cx, cy] = centerOf(rect);
  return {
    x0: cx - newWidth / 2,
    y0: cy - newHeight / 2,
    x1: cx + newWidth / 2,
    y1: cy + newHeight / 2,
  };
};

/**
 * 把框收进 stage，并夹住最小尺寸。位置优先（整体平移），装不下时等比缩小。
 */
export const clampZoneRect = (
  rect: ZoneRect,
  stage: {width: number; height: number},
): ZoneRect => {
  let width = Math.max(rect.x1 - rect.x0, MIN_ZONE_SIZE);
  let height = Math.max(rect.y1 - rect.y0, MIN_ZONE_SIZE);
  const shrink = Math.min(1, stage.width / width, stage.height / height);
  if (shrink < 1) {
    width *= shrink;
    height *= shrink;
  }
  const [cx, cy] = centerOf(rect);
  const x0 = clamp(cx - width / 2, 0, Math.max(0, stage.width - width));
  const y0 = clamp(cy - height / 2, 0, Math.max(0, stage.height - height));
  return {x0, y0, x1: x0 + width, y1: y0 + height};
};

/**
 * 规整请求里带上的 4 个框：数量不足用默认值补，数值非法丢弃，
 * 比例合法时把每个框收敛到该比例。返回的一定是 4 个可用矩形。
 */
export const sanitizeZoneRects = (
  raw: unknown,
  ratio: ResolvedZoneRatio,
  fallbacks: ZoneRect[],
  stage: {width: number; height: number},
): ZoneRect[] => {
  const input = Array.isArray(raw) ? raw : [];
  return QUAD_ZONE_IDS.map((_, index) => {
    const fallback = fallbacks[index] ?? fallbacks[0];
    const candidate = input[index];
    let rect: ZoneRect = fallback;
    if (
      candidate &&
      Number.isFinite(Number(candidate.x0)) &&
      Number.isFinite(Number(candidate.y0)) &&
      Number.isFinite(Number(candidate.x1)) &&
      Number.isFinite(Number(candidate.y1))
    ) {
      rect = {
        x0: Number(candidate.x0),
        y0: Number(candidate.y0),
        x1: Number(candidate.x1),
        y1: Number(candidate.y1),
      };
      if (rect.x1 <= rect.x0 || rect.y1 <= rect.y0) rect = fallback;
    }
    rect = applyRatioToRect(rect, ratio);
    return clampZoneRect(rect, stage);
  });
};

export type ZoneHandle =
  | 'move'
  | 'nw'
  | 'n'
  | 'ne'
  | 'e'
  | 'se'
  | 's'
  | 'sw'
  | 'w';

/**
 * 拖动 8 个操作点（4 角 + 4 边中点）或整体移动后的新矩形。
 *
 * - 比例合法：角与边中点都保持 width / height = ratio；角以对角为锚点，
 *   边中点以对边为锚点、另一维按比例一起变。
 * - 比例非法（null）：自由模式，角同时改宽高，边中点只改对应的一维。
 *
 * 前端 index.html 里有一份等价的 JS 实现（浏览器不能 import TS），
 * 两份逻辑由 `scripts/quad/quad-camera.test.mjs` 对照验证。
 */
export const resizeZoneRect = (
  start: ZoneRect,
  handle: ZoneHandle,
  dx: number,
  dy: number,
  ratio: ResolvedZoneRatio,
  stage: {width: number; height: number},
): ZoneRect => {
  if (handle === 'move') {
    return clampZoneRect(
      {x0: start.x0 + dx, y0: start.y0 + dy, x1: start.x1 + dx, y1: start.y1 + dy},
      stage,
    );
  }

  const isCorner = handle.length === 2;
  const west = handle.includes('w');
  const east = handle.includes('e');
  const north = handle.includes('n');
  const south = handle.includes('s');

  // 锚点：角 = 对角，边中点 = 对边中点。
  const anchorX = west ? start.x1 : east ? start.x0 : centerOf(start)[0];
  const anchorY = north ? start.y1 : south ? start.y0 : centerOf(start)[1];
  const signX = west ? -1 : east ? 1 : 0;
  const signY = north ? -1 : south ? 1 : 0;

  let width = Math.max(start.x1 - start.x0, MIN_ZONE_SIZE);
  let height = Math.max(start.y1 - start.y0, MIN_ZONE_SIZE);

  if (ratio) {
    // 以「指针把框拉到多大」为主导，另一维按比例跟随。
    const pointerX = (west ? start.x0 : east ? start.x1 : centerOf(start)[0]) + dx;
    const pointerY = (north ? start.y0 : south ? start.y1 : centerOf(start)[1]) + dy;
    const pulledW = Math.abs(pointerX - anchorX);
    const pulledH = Math.abs(pointerY - anchorY);
    const newWidth = isCorner
      ? Math.max(pulledW, pulledH * ratio.ratio, MIN_ZONE_SIZE)
      : east || west
        ? Math.max(pulledW, MIN_ZONE_SIZE)
        : Math.max(width, pulledH * ratio.ratio);
    width = newWidth;
    height = newWidth / ratio.ratio;
  } else if (isCorner) {
    const pointerX = (west ? start.x0 : start.x1) + dx;
    const pointerY = (north ? start.y0 : start.y1) + dy;
    width = Math.max(Math.abs(pointerX - anchorX), MIN_ZONE_SIZE);
    height = Math.max(Math.abs(pointerY - anchorY), MIN_ZONE_SIZE);
  } else if (east || west) {
    const pointerX = (west ? start.x0 : start.x1) + dx;
    width = Math.max(Math.abs(pointerX - anchorX), MIN_ZONE_SIZE);
  } else {
    const pointerY = (north ? start.y0 : start.y1) + dy;
    height = Math.max(Math.abs(pointerY - anchorY), MIN_ZONE_SIZE);
  }

  // 边中点：另一维以中心为轴缩放；角：以对角锚点为轴。
  if (isCorner) {
    return clampZoneRect(
      {
        x0: anchorX + Math.min(0, signX * width),
        y0: anchorY + Math.min(0, signY * height),
        x1: anchorX + Math.max(0, signX * width),
        y1: anchorY + Math.max(0, signY * height),
      },
      stage,
    );
  }
  if (east || west) {
    // 垂直方向以中心为轴，水平方向以对边为锚点。
    const cy = centerOf(start)[1];
    return clampZoneRect(
      {
        x0: anchorX + Math.min(0, signX * width),
        y0: cy - height / 2,
        x1: anchorX + Math.max(0, signX * width),
        y1: cy + height / 2,
      },
      stage,
    );
  }
  const cx = centerOf(start)[0];
  return clampZoneRect(
    {
      x0: cx - width / 2,
      y0: anchorY + Math.min(0, signY * height),
      x1: cx + width / 2,
      y1: anchorY + Math.max(0, signY * height),
    },
    stage,
  );
};

/* -------------------------------------------------------------------------- *
 * 4. 默认框与分区视口
 * -------------------------------------------------------------------------- */

/**
 * 4 个默认虚线框，直接是「开场全图」1080×1920 stage 的绝对像素坐标，
 * 顺序与 QUAD_ZONE_IDS 一致（北 / 东北 / 中 / 南）。
 *
 * 来源：用户 2026-11-30 在「4分运镜」预览里手动调整、并用它生成
 * thai-rank.mp4 的那 4 个框（out/generated/thai-rank.props.json 的
 * project.zoneRects）。用户确认把这组框固化成默认值，以后切到 4分运镜 /
 * 点「重置分区框」/ 清缓存都直接落回这组，只在它上面微调。
 *
 * 之前有两版默认框：①按「颜色区外接框 + 呼吸空间 + 外扩」生成，实测比
 * 示意图黑框大 30%～46%；②按示意图黑框映射到全图投影生成。两版都是
 * 「推导」出来的，与用户实际想要的取景仍有偏差，现改为直接采用用户实调
 * 的成片坐标。4 个框宽:长都约 9:15，彼此有重叠。
 */
export const DEFAULT_ZONE_RECTS: ZoneRect[] = [
  {x0: 113.7321793762344, y0: 77.06675137505817, x1: 534.7182483140454, y1: 778.7101996047431}, // 北部 · 橙
  {x0: 533.829420240706, y0: 330.81503795939807, x1: 996.5291569264627, y1: 1101.9812657689924}, // 东北部 · 绿
  {x0: 266.3547397549918, y0: 722.3103804265052, x1: 565.8122539058617, y1: 1221.4062373446218}, // 中部 · 红
  {x0: 172.46973372698483, y0: 1154.6213573779141, x1: 595.177075798301, y1: 1859.133594163441}, // 南部 · 灰
];

/** 保持中心、按「面积相等」折算到设定比例：不会像外扩那样把框撑大。 */
const equalAreaRatioRect = (
  rect: ZoneRect,
  ratio: ResolvedZoneRatio,
): ZoneRect => {
  if (!ratio) return rect;
  const width = Math.max(rect.x1 - rect.x0, MIN_ZONE_SIZE);
  const height = Math.max(rect.y1 - rect.y0, MIN_ZONE_SIZE);
  const newHeight = Math.sqrt((width * height) / ratio.ratio);
  const newWidth = newHeight * ratio.ratio;
  const [cx, cy] = centerOf(rect);
  return {
    x0: cx - newWidth / 2,
    y0: cy - newHeight / 2,
    x1: cx + newWidth / 2,
    y1: cy + newHeight / 2,
  };
};

/**
 * 4 分运镜的默认框 = 上面固化的 4 个 stage 坐标（夹进画布内）。
 *
 * 9:15 时这 4 个框本身就是 9:15，equalAreaRatioRect 折算后仍是原框，默认
 * 精确等于用户实调的那组；用户改分区比例时按「面积相等」折到新比例；非法
 * 比例则原样返回、解除锁定。请求里若带了手动拖过的 zoneRects，下游
 * sanitizeZoneRects 会优先用它们，这里只作缺省。
 *
 * intro / geojson 保留在签名里是为了兼容预览、渲染、测试三处调用点：默认框
 * 现在是绝对 stage 坐标，不再依赖投影或 GeoJSON 推导。
 */
export const defaultZoneRects = (
  intro: FramingViewport,
  _geojson: {features: Array<{properties?: {provinceId?: string}; geometry: unknown}>},
  ratio: ResolvedZoneRatio,
): ZoneRect[] => {
  const stage = intro?.stage ?? {width: 1080, height: 1920};
  return QUAD_ZONE_IDS.map((_zone, index) =>
    clampZoneRect(equalAreaRatioRect(DEFAULT_ZONE_RECTS[index], ratio), stage),
  );
};

/**
 * 某个分区的「取景视口」。
 *
 * 目标：把 intro 全图投影下的虚线框放大 k 倍，使框中心落在核心框中心、
 * 框整体装进核心框（contain）。推导见 README 的实现说明：因为 squash 是
 * 围绕核心框中心的 y 方向线性缩放，把框中心的屏幕像素 invert 回经纬度，
 * 再让该经纬度落回核心框中心，得到的投影与「像素空间放大 k 倍」完全等价，
 * 所以可以直接复用 blendViewport 做镜头插值。
 */
export const zoneViewport = (
  intro: FramingViewport,
  rect: ZoneRect,
  coreRect: FramingRect,
): FramingViewport => {
  const coreWidth = Math.max(coreRect.x1 - coreRect.x0, 1);
  const coreHeight = Math.max(coreRect.y1 - coreRect.y0, 1);
  const boxWidth = Math.max(rect.x1 - rect.x0, 1);
  const boxHeight = Math.max(rect.y1 - rect.y0, 1);
  const k = Math.min(coreWidth / boxWidth, coreHeight / boxHeight);
  const [cx, cy] = centerOf(rect);
  const projection = createProjection(intro);
  const inverted = projection.invert ? projection.invert([cx, cy]) : null;
  const center: [number, number] =
    inverted && Number.isFinite(inverted[0]) && Number.isFinite(inverted[1])
      ? [inverted[0], inverted[1]]
      : [...intro.center];
  const scale = k * intro.scale;
  const pivot: [number, number] = [
    (coreRect.x0 + coreRect.x1) / 2,
    (coreRect.y0 + coreRect.y1) / 2,
  ];
  const origin = geoMercator().scale(scale).translate([0, 0]);
  const projected = origin(center) ?? [0, 0];
  const translate: [number, number] = [
    pivot[0] - projected[0],
    pivot[1] - projected[1],
  ];
  return {
    ...intro,
    center,
    zoom: scaleToZoom(scale),
    scale,
    translate,
    rect: coreRect,
    labelRect: coreRect,
    // 分区视口不再做「覆盖率」检查：镜头对准的是用户画的框，不是排名点集。
    coverage: 1,
    coveredCount: intro.totalCount,
    droppedIds: [],
    warnings: [...(intro.warnings ?? [])],
  };
};

/* -------------------------------------------------------------------------- *
 * 5. 解说时间线 → 镜头序列
 * -------------------------------------------------------------------------- */

export type ZoneKey = QuadZoneId | 'country';

export type ShotProvince = {
  provinceId: string;
  /** 名次播报开始（镜头起飞） */
  windowStart: number;
  /** 府名开口（镜头落位，府同时点亮） */
  revealAt: number;
};

export type CameraShot = {
  start: number;
  end: number;
  from: ZoneKey;
  to: ZoneKey;
};

/**
 * 生成镜头序列：
 * - 开场：全图 → 第一个解说府所在分区，沿用现有 camera 窗口；
 * - 相邻府同区：不生成镜头（镜头不动，只换高亮颜色）；
 * - 跨区：在该府名次播报段内插值，府名开口时落位；
 * - 片尾：所有排名解说完 → 拉回全图，正好赶在完整榜单亮起时到全图。
 */
export const buildCameraShots = (
  provinces: ShotProvince[],
  camera: {start: number; end: number},
  finalStart: number,
  finaleAt: number,
): CameraShot[] => {
  const shots: CameraShot[] = [];
  let current: ZoneKey = 'country';
  let lastReveal = camera.start;

  provinces.forEach((province, index) => {
    const zone = zoneOfProvince(province.provinceId);
    // 未知 id：保持当前镜头，不制造一次无意义的运镜。
    if (!zone || zone === current) {
      lastReveal = province.revealAt;
      return;
    }
    const start =
      index === 0
        ? Math.min(camera.start, Math.max(0, province.revealAt - 1))
        : Math.max(lastReveal, Math.min(province.windowStart, province.revealAt - 1));
    const end = Math.max(start + 1, index === 0 ? camera.end : province.revealAt);
    shots.push({start, end, from: current, to: zone});
    current = zone;
    lastReveal = province.revealAt;
  });

  if (current !== 'country') {
    const start = Math.max(finalStart, lastReveal);
    const end = Math.max(start + 1, finaleAt);
    shots.push({start, end, from: current, to: 'country'});
  }
  return shots;
};

export type CameraState = {from: ZoneKey; to: ZoneKey; progress: number};

/** 某一帧处于哪一段运镜（或停在哪一个分区 / 全图）。 */
export const cameraStateAtFrame = (
  shots: CameraShot[],
  frame: number,
): CameraState => {
  let resting: ZoneKey = 'country';
  for (const shot of shots) {
    if (frame < shot.start) return {from: resting, to: resting, progress: 1};
    if (frame <= shot.end) {
      const span = Math.max(1, shot.end - shot.start);
      return {
        from: shot.from,
        to: shot.to,
        progress: clamp((frame - shot.start) / span, 0, 1),
      };
    }
    resting = shot.to;
  }
  return {from: resting, to: resting, progress: 1};
};

/* -------------------------------------------------------------------------- *
 * 6. 请求级配置
 * -------------------------------------------------------------------------- */

export type QuadCameraConfig = {
  cameraMode: 'whole' | 'quad';
  zoneRatio: string;
  zoneRects: ZoneRect[];
  ratio: ResolvedZoneRatio;
};

export const normalizeQuadCamera = (
  raw: {cameraMode?: unknown; zoneRatio?: unknown; zoneRects?: unknown} | undefined,
  fallbacks: ZoneRect[],
  stage: {width: number; height: number},
): QuadCameraConfig => {
  const cameraMode = raw?.cameraMode === 'quad' ? 'quad' : 'whole';
  const zoneRatio = String(raw?.zoneRatio ?? DEFAULT_ZONE_RATIO).trim() || DEFAULT_ZONE_RATIO;
  const ratio = parseZoneRatio(zoneRatio);
  return {
    cameraMode,
    zoneRatio,
    ratio,
    zoneRects: sanitizeZoneRects(raw?.zoneRects, ratio, fallbacks, stage),
  };
};
