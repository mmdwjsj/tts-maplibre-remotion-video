/**
 * 视频标题（三行）与附言（三行）的排版算法 —— 2026-12-01。
 *
 * 「3 / 视频与 TTS 设置」里原来只有一个 `#title` 输入框，成片是一行 `<h1>`。
 * 现在拆成「头 / 核心 / 次级」三行 + 标题下方的三行附言：
 *
 *  - 头（head）  ：Kanit Bold(700)      深蓝 #123B67
 *  - 核心（core）：Kanit Bold(700)      深蓝 #123B67
 *  - 次级（sub） ：Kanit ExtraBold(800) 橙 #F28C28（默认，可由颜色框自调）
 *  - 三行都水平居中；每行右侧各有「字体大小」框，可单独调字号（默认统一
 *    TITLE_UNIFORM_FONT = 68，即不调时三行仍等大）；任一行为空则该行不占位，
 *    三行全空则不画白色条带。
 *  - 字号框**显式填过（≠ 默认字号）就以填的值为准**，不再被 fitFontSize 的
 *    「能放下的最大字号」塌缩压回（修「长标题填 100 却没变化、两边留白多」）；
 *    没动过的行仍按 fitFontSize 自动缩小防超屏，默认观感不变。附言三行同理。
 *    见 resolveUserFontSize：显式大字号下超长文字由容器裁切兜底，预览与成片
 *    同源可见，用户可缩短文案或调小字号。
 *  - 白色条带：不透明度由网页「条带透明度」框控制（0~1，默认 0.4 = 40% 白，
 *    2026-12-03 起可调），宽度 = 整个视频屏幕宽（1080），高度 = 三行实际内容
 *    高 + 上下内边距；规整后的 bandColor 由预览 / 安全区审计 / 成片同读，
 *    见 normalizeBandOpacity / bandColorFor。它只是背景，不参与安全区元素审计。
 *  - 附言：条带下方、右对齐、不在条带上；三行都可空可删，空行不占位。
 *    与标题的间距由网页「与标题间隔距离」框控制（默认 50px），预览 / 安全区
 *    审计 / 成片同读 resolveTitleLayout 规整后的 postscriptGap。
 *  - 附言整体平移：网页「与标题间隔距离」旁的「附言整体平移」框（默认 5px，
 *    可填负数）：正数三行整体右移、负数左移，只改水平位置、不影响总高。规整后
 *    的 postscriptOffsetX 由预览 / 成片同读，见 normalizePostscriptOffsetX。
 *  - 单位（unitOverlay，2026-12-06）：「3 / 视频与 TTS 设置」里「输出文件名」
 *    上方新增的一栏，片头卡片上**独立的一行文字**（如「单位：人」），与读数里
 *    每个府自己的 `unit` 列无关，**不要**和 ProjectData.unit（读数单位兜底）
 *    混用。文本框留空则完全不画；有值时沿用附言样式（Kanit、深蓝 #123B67、
 *    白色细描边 halo、右对齐），默认落在附言最后一行下方 250px 的蓝色海洋
 *    背景上。位置由「左右平移 / 上下平移」两个框调整（默认 0 / 250，可负），
 *    字号由右侧字号框调（默认 22，显式改过则不再自动缩字）。几何量
 *    `topFromBand`（相对条带顶）与 `right`（右对齐锚点 x）由这里一次算好，
 *    预览 SVG 与成片 header 内的绝对定位同读，逐像素同源。它**不占文档流**、
 *    不计入 `totalHeight`（安全区 header 审计高度不变），显示时机完全跟随
 *    标题 / 附言的淡出曲线（开场出现、运镜到排名府时消失、片尾不回来）。
 *
 * 这是**唯一**一份标题排版定义：渲染端 `ThailandRankingVideo`、服务端
 * `/api/framing/preview`（下发给网页预览）、以及安全区审计的 `header:title`
 * 矩形都从这里取值，所以网页看到的三行版面、条带高度与 MP4 完全一致。
 *
 * 模块零 import，保持可被 Node 类型擦除后直接执行（与 labelPlacement 一致）。
 */

/* -------------------------------------------------------------------------- *
 * 配色与字体
 * -------------------------------------------------------------------------- */

/** 设计画布宽度（1080×1920 竖屏）。条带宽度等于它，即「整个视频屏幕宽」。 */
export const TITLE_CANVAS_WIDTH = 1080;

/** Kanit：项目把 Bold(700) / ExtraBold(800) 两个 TTF 放在 public/fonts。 */
export const TITLE_FONT_FAMILY = '"Kanit", "Noto Sans Thai", Arial, sans-serif';
export const TITLE_FONT_WEIGHTS = {head: 700, core: 700, sub: 800} as const;

/** 标题三行 / 条带 / 附言的配色。 */
export const TITLE_COLORS = {
  head: '#123B67',
  core: '#123B67',
  /** 次级默认橙色；用户可用颜色框改，改后由 `titleSubColor` 覆盖。 */
  sub: '#F28C28',
  /** 条带：默认约 40% 不透明度的白；2026-12-03 起透明度可由网页调整，
   *  这里只作为缺省 / 旧代码回落的常量，实际生效值见 TitleLayout.bandColor。 */
  band: 'rgba(255, 255, 255, 0.4)',
  /** 附言：深蓝 + 白色细描边，压在蓝海 / 白陆地上都可读。 */
  postscript: '#123B67',
  postscriptHalo: '#FFFFFF',
} as const;

/**
 * 标题白色条带的**不透明度**（2026-12-03 用户要求可调）：0 = 全透明，
 * 1 = 全白实心，默认 0.4（即历史写死的 40% 白）。网页「3 / 视频与 TTS
 * 设置」的「条带透明度」数字框直送这里，经 normalizeBandOpacity 规整后由
 * resolveTitleLayout 输出 bandOpacity / bandColor；预览、安全区审计、成片
 * 都读那一份，不再各自引用 TITLE_COLORS.band。
 */
export const TITLE_BAND_OPACITY = 0.4;
export const TITLE_BAND_OPACITY_MIN = 0;
export const TITLE_BAND_OPACITY_MAX = 1;
/** 条带底色固定为白，只调 alpha。 */
const TITLE_BAND_RGB = '255, 255, 255';
/** 按不透明度拼 rgba；0.4 时与 TITLE_COLORS.band 是同一个字符串，逐像素不变。 */
export const bandColorFor = (opacity: number): string =>
  `rgba(${TITLE_BAND_RGB}, ${opacity})`;

/* -------------------------------------------------------------------------- *
 * 排版标尺（设计画布像素）
 * -------------------------------------------------------------------------- */

/**
 * 标题三行**统一基础字号**（2026-12-01 用户要求「三行大小一致」）：
 * 头 / 核心 / 次级都从同一个字号出发，再由 resolveTitleLayout 按最长行
 * 整组一起缩小，所以任何内容组合下三行都严格等大、且不会超出屏幕。
 * 取 68 = 原来「核心」的字号，即把原本偏小的「头(40) / 次级(30)」提到
 * 与主标题一致，修掉「第三行 TOP 比第二行小那么多」的问题。
 * 想整体调大调小，只改这一个常量即可。
 */
export const TITLE_UNIFORM_FONT = 68;
/** 三行基础字号全部相同（保留按 key 取值的形态，兼容旧引用 / 测试）。 */
export const TITLE_BASE_FONT = {
  head: TITLE_UNIFORM_FONT,
  core: TITLE_UNIFORM_FONT,
  sub: TITLE_UNIFORM_FONT,
} as const;
/** 缩字下限：再长也不能小于这个字号（配合容器 overflow 兜底，绝不超屏）。 */
export const TITLE_MIN_FONT = 16;
/**
 * 网页每行右侧「字体大小」框的允许范围。缺省 / 非法值回落到该行的基础字号
 * （标题 TITLE_UNIFORM_FONT、附言 POSTSCRIPT_BASE_FONT），标题与附言共用。
 */
export const FONT_SIZE_MIN = 8;
export const FONT_SIZE_MAX = 200;
/** 行高系数：行高 = 字号 × 该系数。 */
export const TITLE_LINE_HEIGHT_RATIO = 1.18;
/** 条带内文字左右留白（决定 fitFontSize 的可用宽度）。 */
export const TITLE_SIDE_PADDING = 48;
/** 条带上下内边距；三行内容高再加这两份就是条带高度。 */
export const TITLE_BAND_PADDING_Y = 20;

/**
 * 附言与标题条带（三行）之间的垂直间距。网页「附言」右侧新增一个可填的
 * 「与标题间隔距离」数字框，默认 50px、可随时改；这里 50 是**回落默认值**
 * ——请求没带 / 带非法值时用它。实际生效值经 normalizePostscriptGap 规整后
 * 写进 TitleLayout.postscriptGap，预览 / 安全区审计 / 成片都读那一份。
 */
export const POSTSCRIPT_GAP = 50;
export const POSTSCRIPT_GAP_MIN = 0;
export const POSTSCRIPT_GAP_MAX = 600;
/** 附言：基础字号、行高系数、右侧留白、halo 宽度。 */
export const POSTSCRIPT_BASE_FONT = 22;
export const POSTSCRIPT_LINE_HEIGHT_RATIO = 1.35;
export const POSTSCRIPT_SIDE_PADDING = 48;
export const POSTSCRIPT_HALO_WIDTH = 3;
/**
 * 附言三行整体水平平移（px）：网页「与标题间隔距离」旁的新框，默认 5px。
 * 正数右移、负数左移；只作用于右对齐的附言块整体位移，不改变条带与总高。
 * 这是**回落默认值**——请求没带 / 带非法值时用它；实际生效值经
 * normalizePostscriptOffsetX 规整后写进 TitleLayout.postscriptOffsetX。
 */
export const POSTSCRIPT_OFFSET_X = 5;
export const POSTSCRIPT_OFFSET_X_MIN = -600;
export const POSTSCRIPT_OFFSET_X_MAX = 600;

/* -------------------------------------------------------------------------- *
 * 单位（片头独立一行文字）
 * -------------------------------------------------------------------------- */

/**
 * 「单位」上下平移（px）：以**附言最后一行底部**为基准往下 250px，落在蓝色
 * 海洋背景上（2026-12-06 用户拍板 250）。这是网页「上下平移」框的默认值，
 * 缺省 / 非法值回落它；填负数可往上移回附言附近。范围给到 ±1200，够在
 * 1920 高的画布里自由挪动，同时不会把文字推到荒谬的坐标。
 */
export const UNIT_OVERLAY_OFFSET_Y = 250;
export const UNIT_OVERLAY_OFFSET_Y_MIN = -1200;
export const UNIT_OVERLAY_OFFSET_Y_MAX = 1200;
/** 「单位」左右平移（px）：以右对齐锚点（画布宽 - 附言右侧留白）为基准，
 *  默认 0 即与附言右对齐；正数右移 / 负数左移，可填负数。 */
export const UNIT_OVERLAY_OFFSET_X = 0;
export const UNIT_OVERLAY_OFFSET_X_MIN = -600;
export const UNIT_OVERLAY_OFFSET_X_MAX = 600;
/** 「单位」默认字号：沿用附言基础字号 22；右侧字号框显式改过则以填值为准。 */
export const UNIT_OVERLAY_BASE_FONT = POSTSCRIPT_BASE_FONT;
/**
 * 「单位」换行开关（2026-12-06）：下拉「不换行 / 换行」，默认 `nowrap`
 * ——即上一轮的单行右对齐效果，旧 props / 没带该字段的请求逐帧不变。
 * 选 `wrap` 时**只按从左到右第一个分隔符切一刀**（分隔符含 `/`、`／`、
 * `:`、`：`、空白，2026-12-10 新增 `...`、`…`、`-`），最多 2 行：第一刀
 * 之后的内容原样成一行、内部分隔符不再切也不删除，分隔符本身不显示；
 * 多行**同样右对齐**，每行右端都贴住 right 锚点（2026-12-06 第三轮用户
 * 把换行改回右对齐，详见 splitUnitOverlayLines）。
 */
export type UnitOverlayWrap = 'nowrap' | 'wrap';
export const UNIT_OVERLAY_WRAP_DEFAULT: UnitOverlayWrap = 'nowrap';

/* -------------------------------------------------------------------------- *
 * 数据结构
 * -------------------------------------------------------------------------- */

export type TitleLineKey = 'head' | 'core' | 'sub';

/** 网页三个标题输入框直送这里；三个字段都可空。 */
export type TitleLines = {
  head?: string;
  core?: string;
  sub?: string;
};

export type ResolvedTitleLine = {
  key: TitleLineKey;
  text: string;
  fontSize: number;
  lineHeight: number;
  color: string;
  fontWeight: number;
  fontFamily: string;
};

export type ResolvedPostscriptLine = {
  text: string;
  fontSize: number;
  lineHeight: number;
  color: string;
  fontFamily: string;
};

/**
 * 片头「单位」文字：留空时整个 TitleLayout.unitOverlay 为 null（预览与成片
 * 都不画）。几何量在这里一次算好，避免预览 SVG 与成片各自推导位置。
 * 2026-12-06 起支持「换行」：多行与单行一样右对齐，每行右端贴 right。
 */
export type ResolvedUnitOverlay = {
  /** 文本框原文（trim 后），不换行时就是唯一一行；换行时仅用于回查。 */
  text: string;
  /** 实际生效的换行开关。 */
  wrap: UnitOverlayWrap;
  /** 实际要画的行：不换行 = [text]；换行 = 按分隔符切分后的非空段。 */
  lines: string[];
  fontSize: number;
  lineHeight: number;
  /** 整块高度 = lines.length × lineHeight（不换行时等于单行高）。 */
  blockHeight: number;
  /** 整块宽度（换行时 = 最长行估宽 px；不换行时为 0）。仅作审计 / 测试用，
   *  右对齐定位不依赖它。 */
  blockWidth: number;
  color: string;
  fontFamily: string;
  /** 白色细描边（halo）颜色与宽度，沿用附言，压在亮蓝海洋上可读。 */
  halo: string;
  haloWidth: number;
  /** 实际生效的左右 / 上下平移（px，已规整）。 */
  offsetX: number;
  offsetY: number;
  /** 相对「条带顶」的垂直偏移：成片 header 的 top 就是条带顶，直接用它；
   *  预览 SVG 用 bandTop + 它，两边同源。附言全空时从条带底起算。 */
  topFromBand: number;
  /** 右对齐锚点 x（设计画布坐标）= 画布宽 - 附言右侧留白 + offsetX。
   *  单行与多行都用它：每行右端都贴住这里。 */
  right: number;
  /** 实际落笔锚点 x：两种模式恒等于 right（2026-12-06 第三轮起换行也
   *  右对齐）。保留字段供预览 SVG / 时间轴回查统一读取。 */
  anchorX: number;
  /** SVG / HTML 对齐口径：当前两种模式恒为 `end`（右对齐）；保留 `start`
   *  分支供两端通用读取兼容，将来若改回左对齐只动本模块即可。 */
  textAnchor: 'end' | 'start';
};

export type TitleLayout = {
  /** 只含有内容的行，顺序固定 头 → 核心 → 次级。 */
  lines: ResolvedTitleLine[];
  /** 条带宽度（= 屏幕宽）、高度（0 表示三行全空、不画条带）。 */
  bandWidth: number;
  bandHeight: number;
  /** 实际生效的条带不透明度（0~1，默认 0.4）与拼好的 rgba 颜色。
   *  网页预览、安全区审计、成片都读 bandColor，不再各自引用写死的常量。 */
  bandOpacity: number;
  bandColor: string;
  /** 只含有内容的附言行。 */
  postscript: ResolvedPostscriptLine[];
  postscriptHeight: number;
  /** 实际生效的「附言与标题间距」（px，规整后）。 */
  postscriptGap: number;
  /** 实际生效的「附言整体平移」（px，规整后；正数右移 / 负数左移）。 */
  postscriptOffsetX: number;
  /** 条带 + 附言总高（审计用的 header 高度）。**不含**单位块：它在 header
   *  里绝对定位、不占文档流，纳入审计会把 header 矩形凭空拉高 250px。 */
  totalHeight: number;
  /** 片头「单位」文字；文本框留空时为 null（不画）。 */
  unitOverlay: ResolvedUnitOverlay | null;
  /** 规整后实际生效的次级颜色（回落默认橙）。 */
  subColor: string;
};

export type TitleLayoutInput = {
  titleLines?: unknown;
  /** 次级行颜色（网页颜色框）；非法 / 缺省回落 TITLE_COLORS.sub。 */
  titleSubColor?: unknown;
  /** 标题白色条带的不透明度（0~1，网页「条带透明度」框）；缺省 / 非法回落
   *  TITLE_BAND_OPACITY（0.4），经 normalizeBandOpacity 规整后生效。 */
  bandOpacity?: unknown;
  /** 附言三行：数组或 {line1,line2,line3} 都接受。 */
  postscript?: unknown;
  /** 附言与标题条带的间距（px）；缺省 / 非法回落 POSTSCRIPT_GAP。 */
  postscriptGap?: unknown;
  /** 附言三行整体水平平移（px）；缺省 / 非法回落 POSTSCRIPT_OFFSET_X。 */
  postscriptOffsetX?: unknown;
  /** 标题三行各自的字体大小（网页每行右侧的字号框，按 head/core/sub 取值）。 */
  titleFontSizes?: unknown;
  /** 附言三行各自的字体大小（按原始行号，最多 3 个）。 */
  postscriptFontSizes?: unknown;
  /** 片头「单位」文本框内容；空白 / 非字符串一律视为「不显示」。 */
  unitOverlay?: unknown;
  /** 「单位」字体大小（px）；缺省 / 非法回落 UNIT_OVERLAY_BASE_FONT（22）。 */
  unitOverlayFontSize?: unknown;
  /** 「单位」左右平移（px）；缺省 / 非法回落 0，可负。 */
  unitOverlayOffsetX?: unknown;
  /** 「单位」上下平移（px）；缺省 / 非法回落 250，可负。 */
  unitOverlayOffsetY?: unknown;
  /** 「单位」换行开关（网页下拉 'nowrap' / 'wrap'）；缺省 / 非法回落 'nowrap'。 */
  unitOverlayWrap?: unknown;
  /** 兼容旧 props：没给 titleLines 时，把旧 title 当核心行、subtitle 当次级行。 */
  title?: unknown;
  subtitle?: unknown;
};

/* -------------------------------------------------------------------------- *
 * 规整
 * -------------------------------------------------------------------------- */

const asTrimmed = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

/** 合法 #RRGGBB / #RGB 才采用，否则回落默认橙。 */
export const normalizeSubColor = (value: unknown): string => {
  if (typeof value !== 'string') return TITLE_COLORS.sub;
  const v = value.trim();
  return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(v)
    ? v
    : TITLE_COLORS.sub;
};

/**
 * 「条带透明度」规整：接受 number 或数字字符串（网页 number input 的值是
 * 字符串）。空白 / 非数字 / NaN / Infinity 回落默认 TITLE_BAND_OPACITY；有效
 * 值夹到 [0, 1] 并保留两位小数（避免 0.30000000000000004 这种浮点噪声写进
 * 产物或与预览不一致）。0 = 全透明、1 = 全白实心；渲染、预览、审计同读一份。
 */
export const normalizeBandOpacity = (raw: unknown): number => {
  if (typeof raw === 'string' && raw.trim() === '') return TITLE_BAND_OPACITY;
  const n = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return TITLE_BAND_OPACITY;
  const clamped = Math.min(
    TITLE_BAND_OPACITY_MAX,
    Math.max(TITLE_BAND_OPACITY_MIN, n),
  );
  return Math.round(clamped * 100) / 100;
};

/** 三个标题字段：非字符串 / 空白一律当作「这一行没填」。 */
export const normalizeTitleLines = (
  raw: unknown,
  fallbackTitle?: unknown,
  fallbackSubtitle?: unknown,
): TitleLines => {
  const source =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null;
  // 旧 props 兼容：完全没给 titleLines 时，旧单标题落到核心行（不白屏）。
  const lines = source
    ? {
        head: asTrimmed(source.head),
        core: asTrimmed(source.core),
        sub: asTrimmed(source.sub),
      }
    : {
        head: '',
        core: asTrimmed(fallbackTitle),
        sub: asTrimmed(fallbackSubtitle),
      };
  return {head: lines.head || undefined, core: lines.core || undefined, sub: lines.sub || undefined};
};

/** 附言三行：过滤空行后保持顺序；支持数组或 line1/2/3 对象。 */
export const normalizePostscript = (raw: unknown): string[] => {
  let values: unknown[];
  if (Array.isArray(raw)) {
    values = raw.slice(0, 3);
  } else if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    values = [obj.line1, obj.line2, obj.line3];
  } else {
    values = [];
  }
  return values.map(asTrimmed).filter(Boolean);
};

/**
 * 「与标题间隔距离」规整：接受 number 或数字字符串（网页 number input 的值是
 * 字符串）。空白 / 非数字 / NaN / Infinity 一律回落默认 POSTSCRIPT_GAP；有效值
 * 四舍五入取整并夹到 [MIN, MAX]，避免负值把附言叠到条带上、或超大值把附言
 * 顶出 1920 高的画布。渲染 / 预览 / 安全区审计都用这一个返回值。
 */
export const normalizePostscriptGap = (raw: unknown): number => {
  if (typeof raw === 'string' && raw.trim() === '') return POSTSCRIPT_GAP;
  const n = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return POSTSCRIPT_GAP;
  return Math.min(
    POSTSCRIPT_GAP_MAX,
    Math.max(POSTSCRIPT_GAP_MIN, Math.round(n)),
  );
};

/**
 * 「附言整体平移」规整：接受 number 或数字字符串（网页 number input 的值是
 * 字符串）。空白 / 非数字 / NaN / Infinity 回落默认 POSTSCRIPT_OFFSET_X；有效值
 * 四舍五入取整并夹到 [MIN, MAX]。与间距不同，这里**允许负数**（左移），范围
 * 对称，避免极端值把附言推出 1080 宽的画布。渲染 / 预览同读这一个返回值。
 */
export const normalizePostscriptOffsetX = (raw: unknown): number => {
  if (typeof raw === 'string' && raw.trim() === '') return POSTSCRIPT_OFFSET_X;
  const n = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return POSTSCRIPT_OFFSET_X;
  return Math.min(
    POSTSCRIPT_OFFSET_X_MAX,
    Math.max(POSTSCRIPT_OFFSET_X_MIN, Math.round(n)),
  );
};

/**
 * 单行「字体大小」框规整：接受 number 或数字字符串（网页 number input 的值是
 * 字符串）。空白 / 非数字 / NaN / Infinity 回落该行默认字号；有效值四舍五入
 * 取整并夹到 [FONT_SIZE_MIN, FONT_SIZE_MAX]。标题三行与附言三行共用这一套。
 */
export const normalizeFontSize = (raw: unknown, fallback: number): number => {
  if (typeof raw === 'string' && raw.trim() === '') return fallback;
  const n = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, Math.round(n)));
};

/** 标题三行字号框：按 head/core/sub 取值，缺省回落统一基础字号。 */
export const normalizeTitleFontSizes = (
  raw: unknown,
): Record<TitleLineKey, number> => {
  const source =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  return {
    head: normalizeFontSize(source.head, TITLE_UNIFORM_FONT),
    core: normalizeFontSize(source.core, TITLE_UNIFORM_FONT),
    sub: normalizeFontSize(source.sub, TITLE_UNIFORM_FONT),
  };
};

/** 附言三行字号框：固定 3 个槽（按原始行号），缺省回落附言基础字号。 */
export const normalizePostscriptFontSizes = (raw: unknown): number[] => {
  const values = Array.isArray(raw) ? raw : [];
  return [0, 1, 2].map((index) =>
    normalizeFontSize(values[index], POSTSCRIPT_BASE_FONT),
  );
};

/** 「单位」文本：非字符串 / 纯空白一律视为没填（不显示）。 */
export const normalizeUnitOverlayText = (raw: unknown): string => asTrimmed(raw);

/**
 * 「单位」上下平移规整：与附言间距同一套口径（number / 数字字符串，空白、
 * NaN、Infinity 回落默认 250，四舍五入取整并夹到 ±1200）。**允许负数**，
 * 方便把单位往上挪回附言旁。渲染 / 预览 / 时间轴回查都读这一个返回值。
 */
export const normalizeUnitOverlayOffsetY = (raw: unknown): number => {
  if (typeof raw === 'string' && raw.trim() === '') return UNIT_OVERLAY_OFFSET_Y;
  const n = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return UNIT_OVERLAY_OFFSET_Y;
  return Math.min(
    UNIT_OVERLAY_OFFSET_Y_MAX,
    Math.max(UNIT_OVERLAY_OFFSET_Y_MIN, Math.round(n)),
  );
};

/** 「单位」左右平移规整：同 normalizePostscriptOffsetX，默认 0、可负、夹到 ±600。 */
export const normalizeUnitOverlayOffsetX = (raw: unknown): number => {
  if (typeof raw === 'string' && raw.trim() === '') return UNIT_OVERLAY_OFFSET_X;
  const n = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return UNIT_OVERLAY_OFFSET_X;
  return Math.min(
    UNIT_OVERLAY_OFFSET_X_MAX,
    Math.max(UNIT_OVERLAY_OFFSET_X_MIN, Math.round(n)),
  );
};

/** 「单位」字号规整：复用标题 / 附言的 normalizeFontSize，默认 22。 */
export const normalizeUnitOverlayFontSize = (raw: unknown): number =>
  normalizeFontSize(raw, UNIT_OVERLAY_BASE_FONT);

/**
 * 「单位」换行开关规整：只有明确的 `wrap`（或布尔 true）才换行，其余一律
 * `nowrap`。网页下拉的 value 就是 'nowrap' / 'wrap'；缺省 / 非法 / 旧 props
 * 都回落单行，保证改动前逐帧不变。
 */
export const normalizeUnitOverlayWrap = (raw: unknown): UnitOverlayWrap =>
  raw === 'wrap' || raw === true ? 'wrap' : UNIT_OVERLAY_WRAP_DEFAULT;

/**
 * 分隔符原子：长的排前面，保证 `...` 不会被当成三个单点。
 * 原有 `/`、`／`、`:`、`：`、空白；2026-12-10 用户新增 `...` / `…` / `-`。
 */
const UNIT_SEPARATOR_ATOMS = ['...', '…', '／', '/', '：', ':', '-'];
const isUnitSpace = (char: string): boolean => /\s/u.test(char);

/** 返回 text[index] 处分隔符原子的长度；0 = 这里不是分隔符。 */
const unitSeparatorLengthAt = (text: string, index: number): number => {
  for (const atom of UNIT_SEPARATOR_ATOMS) {
    if (text.startsWith(atom, index)) return atom.length;
  }
  return isUnitSpace(text[index] ?? '') ? 1 : 0;
};

/**
 * 把「单位」文本切成实际要画的行（2026-12-10 用户拍板：只切第一刀）。
 *
 *  - `nowrap`：整段原文就是一行（保持上一轮的单行右对齐，逐帧不变）。
 *  - `wrap`  ：从左到右找**最先出现**的分隔符，只切这一刀 ⇒ 最多 2 行；
 *    第一刀之后整段原文**原样**作第 2 行，里面再有 `:` / 空格 / `-` / `…` /
 *    `/` 都不再切、也不删除 —— 所以后面单位里有冒号也没关系。
 *    连续多个分隔符（如 `：  /  `）合并成一刀；切出的空段丢弃不占位。
 *
 * 分隔符：`/`、`／`、`:`、`：`、空白（空格 / 全角空格 / 换行）、
 * `...`（三个半角点）、`…`（U+2026）、`-`。单个 `.` 不算分隔符。
 *
 * 例：`单位：人 / 数据来源：NSO` → `['单位', '人 / 数据来源：NSO']`
 *     `单位...人: 2024`         → `['单位', '人: 2024']`
 *
 * 这是预览 / 成片 / 时间轴回查共用的唯一切分规则，不把正则散到两端。
 */
export const splitUnitOverlayLines = (
  text: string,
  wrap: UnitOverlayWrap,
): string[] => {
  if (!text) return [];
  if (wrap !== 'wrap') return [text];

  // 只找位置最靠前的那一刀；不用 split，避免把第一刀之后的内容再切开。
  let start = -1;
  for (let index = 0; index < text.length; index += 1) {
    if (unitSeparatorLengthAt(text, index) > 0) {
      start = index;
      break;
    }
  }
  if (start < 0) return [text];

  // 连续的分隔符原子整体算一刀，不产生空行 / 前导空白。
  let end = start;
  while (end < text.length) {
    const length = unitSeparatorLengthAt(text, end);
    if (!length) break;
    end += length;
  }

  return [text.slice(0, start).trim(), text.slice(end).trim()].filter(Boolean);
};

/**
 * 附言三行**保留空行槽位**：normalizePostscript 会过滤空行、把后面的行往前
 * 挤，拿过滤后的 index 配字号会把「第 2 行的字号」错配到第 1 行。这里固定
 * 返回 3 个字符串，空串表示那一行没填，字号按原始行号一一对应。
 */
const postscriptSlots = (raw: unknown): string[] => {
  let values: unknown[];
  if (Array.isArray(raw)) {
    values = raw.slice(0, 3);
  } else if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    values = [obj.line1, obj.line2, obj.line3];
  } else {
    values = [];
  }
  return [0, 1, 2].map((index) => asTrimmed(values[index]));
};

/* -------------------------------------------------------------------------- *
 * 字号自适应
 * -------------------------------------------------------------------------- */

/**
 * 一行文字的估算宽度（单位 em；乘字号即 px）。按字符类别取**偏保守的上限**：
 * 拉丁（Kanit 大写偏宽）0.68em、空格 0.32em、泰文 / CJK 1.05em。估得比真实
 * 略大，fitFontSize 缩完后的字一定放得下、不会被容器裁掉。
 *
 * 旧的「visualLength(ASCII×0.55) × TITLE_CHAR_WIDTH(0.6)」是双重折扣，只有
 * 真实字宽的一半左右：长标题被判成「放得下」而不缩，最后被 overflow 切掉 ——
 * 这正是「内容过长自动缩小没实现」的根因。这里改成单一、保守的 em 估算。
 */
export const estimateTextEm = (text: string): number =>
  Array.from(text).reduce((sum, char) => {
    if (char === ' ') return sum + 0.32;
    if (/[\u0000-\u00ff]/.test(char)) return sum + 0.68;
    return sum + 1.05;
  }, 0);

/**
 * 单行不换行、不超出 maxWidth：按保守估宽反推可用字号，放得下就用基础字号，
 * 放不下就缩到刚好装得下（缩到 TITLE_MIN_FONT 封顶）。渲染端再配
 * `overflow: hidden` 兜底，保证任何内容都不会跑到屏幕外。
 */
export const fitFontSize = (
  text: string,
  base: number,
  maxWidth: number,
  min = TITLE_MIN_FONT,
): number => {
  const em = estimateTextEm(text);
  if (em <= 0) return base;
  if (em * base <= maxWidth) return base;
  return Math.max(min, Math.floor(maxWidth / em));
};

/**
 * 字号框语义（2026-12-02 修「长标题填 100 却没变化、两边留白多」）：
 *
 * fitFontSize 给出的是「这行文字能放下的最大字号」，只要用户填的字号超过它，
 * 就一律塌缩到同一个上限值 —— 于是长文本填 68 / 100 / 200 渲染出来完全相同，
 * 字号框形同虚设，字还被压得偏小、两边留白很多。
 *
 * 现在：**用户显式改过字号（≠ 该行默认）就完全尊重填的值**，不再塌缩；只有
 * 保持默认（没动字号框）时才启用自动缩字防超屏。于是
 *  - 默认状态（三行 68 / 附言 22）观感完全不变，仍不超屏；
 *  - 想让字更大就调字号框，立刻生效、两边留白随之减少。
 * 显式大字号下若文字宽度超过可用宽度，由渲染端 `overflow: hidden` 与预览
 * viewBox 裁切兜底，两端同源、预览里实时可见；用户可缩短文案或调小字号。
 */
const resolveUserFontSize = (
  text: string,
  size: number,
  fallback: number,
  maxWidth: number,
): number => (size !== fallback ? size : fitFontSize(text, size, maxWidth));

/* -------------------------------------------------------------------------- *
 * 解析完整版面
 * -------------------------------------------------------------------------- */

export const resolveTitleLayout = (input: TitleLayoutInput = {}): TitleLayout => {
  const rawLines = normalizeTitleLines(input.titleLines, input.title, input.subtitle);
  const subColor = normalizeSubColor(input.titleSubColor);
  // 条带透明度：0.4 时 bandColor 与历史写死的 TITLE_COLORS.band 完全相同，
  // 旧 props / 没带该字段的请求逐像素不变。
  const bandOpacity = normalizeBandOpacity(input.bandOpacity);
  const colors: Record<TitleLineKey, string> = {
    head: TITLE_COLORS.head,
    core: TITLE_COLORS.core,
    sub: subColor,
  };
  const maxTextWidth = TITLE_CANVAS_WIDTH - 2 * TITLE_SIDE_PADDING;
  const titleSizes = normalizeTitleFontSizes(input.titleFontSizes);

  const presentKeys = (['head', 'core', 'sub'] as TitleLineKey[]).filter(
    (key) => rawLines[key],
  );
  // 每行用自己那个字号框作为基础字号（缺省 = 68，三行默认仍等大），再各自过
  // 一次 fitFontSize：放得下就用填的字号，放不下就单独缩到刚好装得下，绝不
  // 超屏。字号只在这里算一次，渲染端 / 预览 / 安全区审计都读 lines[].fontSize。
  const lines: ResolvedTitleLine[] = presentKeys.map((key) => {
    const fontSize = resolveUserFontSize(
      rawLines[key] as string,
      titleSizes[key],
      TITLE_UNIFORM_FONT,
      maxTextWidth,
    );
    return {
      key,
      text: rawLines[key] as string,
      fontSize,
      lineHeight: Math.round(fontSize * TITLE_LINE_HEIGHT_RATIO),
      color: colors[key],
      fontWeight: TITLE_FONT_WEIGHTS[key],
      fontFamily: TITLE_FONT_FAMILY,
    };
  });

  const bandHeight = lines.length
    ? lines.reduce((sum, line) => sum + line.lineHeight, 0) + 2 * TITLE_BAND_PADDING_Y
    : 0;

  // 附言按「原始行号」取字号：空行不占位，但第 2 行填的字号不会被第 1 行的
  // 空行挤掉（normalizePostscript 会压缩数组，所以这里用保留槽位的版本）。
  const psSlots = postscriptSlots(input.postscript);
  const psSizes = normalizePostscriptFontSizes(input.postscriptFontSizes);
  const postscript: ResolvedPostscriptLine[] = psSlots
    .map((text, index) => ({text, base: psSizes[index]}))
    .filter((slot) => slot.text)
    .map(({text, base}) => {
      const fontSize = resolveUserFontSize(
        text,
        base,
        POSTSCRIPT_BASE_FONT,
        TITLE_CANVAS_WIDTH - 2 * POSTSCRIPT_SIDE_PADDING,
      );
      return {
        text,
        fontSize,
        lineHeight: Math.round(fontSize * POSTSCRIPT_LINE_HEIGHT_RATIO),
        color: TITLE_COLORS.postscript,
        fontFamily: TITLE_FONT_FAMILY,
      };
    });
  const postscriptHeight = postscript.reduce((sum, line) => sum + line.lineHeight, 0);
  const postscriptGap = normalizePostscriptGap(input.postscriptGap);
  // 附言整体平移只影响水平位置，不参与总高计算（安全区审计按垂直高度）。
  const postscriptOffsetX = normalizePostscriptOffsetX(input.postscriptOffsetX);
  // 有附言时才把间距计入总高：附言全空则条带下方不占位，间距也就不影响版面。
  const totalHeight =
    bandHeight + (postscriptHeight ? postscriptGap + postscriptHeight : 0);

  // 片头「单位」：留空 → null，预览与成片都不画。几何只在这里算一次：
  // topFromBand 相对条带顶（成片 header 的 top 就是条带顶，预览用 bandTop + 它），
  // right 是右对齐锚点的画布 x。附言全空时从条带底起算，与 totalHeight 同口径。
  // 换行模式：按分隔符切行、整组字号由最长行决定；2026-12-06 第三轮起多行
  // 与单行一样右对齐，每行右端都贴 right（anchorX 恒等于 right、textAnchor
  // 恒为 'end'），整块视觉位置不变。不换行分支的每个字段都与上一轮完全
  // 一致，旧 props 逐帧不变。
  const unitText = normalizeUnitOverlayText(input.unitOverlay);
  const unitWrap = normalizeUnitOverlayWrap(input.unitOverlayWrap);
  const unitLines = splitUnitOverlayLines(unitText, unitWrap);
  const unitOffsetX = normalizeUnitOverlayOffsetX(input.unitOverlayOffsetX);
  const unitOffsetY = normalizeUnitOverlayOffsetY(input.unitOverlayOffsetY);
  const unitMeasure = unitLines.reduce(
    (longest, line) =>
      estimateTextEm(line) > estimateTextEm(longest) ? line : longest,
    '',
  );
  const unitFontSize = resolveUserFontSize(
    unitMeasure,
    normalizeUnitOverlayFontSize(input.unitOverlayFontSize),
    UNIT_OVERLAY_BASE_FONT,
    TITLE_CANVAS_WIDTH - 2 * POSTSCRIPT_SIDE_PADDING,
  );
  const unitLineHeight = Math.round(unitFontSize * POSTSCRIPT_LINE_HEIGHT_RATIO);
  const unitRight = TITLE_CANVAS_WIDTH - POSTSCRIPT_SIDE_PADDING + unitOffsetX;
  const unitBlockWidth = unitLines.length
    ? Math.max(...unitLines.map((line) => estimateTextEm(line) * unitFontSize))
    : 0;
  // 单行 / 多行都是右对齐：落笔锚点恒为 right，不再用最长行估宽反推左边界。
  const unitAnchorX = unitRight;
  // 全是分隔符时切不出任何行，整个块就不画（等价于留空）。
  const unitOverlay: ResolvedUnitOverlay | null =
    unitText && unitLines.length
      ? {
          text: unitText,
          wrap: unitWrap,
          lines: unitLines,
          fontSize: unitFontSize,
          lineHeight: unitLineHeight,
          blockHeight: unitLineHeight * unitLines.length,
          blockWidth: unitWrap === 'wrap' ? unitBlockWidth : 0,
          color: TITLE_COLORS.postscript,
          fontFamily: TITLE_FONT_FAMILY,
          halo: TITLE_COLORS.postscriptHalo,
          haloWidth: POSTSCRIPT_HALO_WIDTH,
          offsetX: unitOffsetX,
          offsetY: unitOffsetY,
          topFromBand: totalHeight + unitOffsetY,
          right: unitRight,
          anchorX: unitAnchorX,
          textAnchor: 'end',
        }
      : null;

  return {
    lines,
    bandWidth: TITLE_CANVAS_WIDTH,
    bandHeight,
    bandOpacity,
    bandColor: bandColorFor(bandOpacity),
    postscript,
    postscriptHeight,
    postscriptGap,
    postscriptOffsetX,
    totalHeight,
    unitOverlay,
    subColor,
  };
};
