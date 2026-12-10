import type {FeatureCollection, Geometry} from 'geojson';
import type {FramingOptions} from './framing/resolveViewport';
import type {SafeAreaResolution, SafePlatform} from './safearea/safeArea';
import type {SmartLabelLayout} from './video/layout/smartLabelLayout';

export type RankingDatum = {
  rank: number;
  provinceId: string;
  province?: string;
  provinceEn: string;
  provinceTh: string;
  value: number;
  valueLabel?: string;
  /** 每个府自己的单位，直接跟在读数数值行后面；留空则不显示。 */
  unit?: string;
  narrationDuration?: number;
};

/**
 * One spoken block of the synthesized narration, in seconds.
 * `opening` is the welcome line; `ranking` maps back to a RankingDatum by rank;
 * `closing` is the optional sign-off, spoken only after the complete ranking has
 * been presented.
 * `gapAfter` is the silence inserted after the block.
 *
 * A ranking line is deliberately two blocks — `part: 'rank'` is the rank
 * announcement (`อันดับ 3`) and `part: 'name'` is the province itself — so the
 * map can light the province the moment its name is voiced. Older props carry
 * neither block and no `part`, which means one whole line per province.
 */
export type AudioSegment = {
  type: 'opening' | 'ranking' | 'closing';
  rank?: number;
  part?: 'rank' | 'name';
  duration: number;
  /**
   * Silence after the block. On the block right before a `closing` segment this
   * carries the finale pause **plus** the whole-ranking hold, which is what puts
   * the sign-off after the complete ranking instead of on top of the last line.
   */
  gapAfter?: number;
};

export type ProjectData = {
  /**
   * 旧的单行标题。2026-12-01 起网页改用 `titleLines` 三行；这里保留仅为
   * 兼容历史 props / 外部 API：当 `titleLines` 缺省时，它回落到「核心」行，
   * `subtitle` 回落到「次级」行（见 resolveTitleLayout）。
   */
  title: string;
  subtitle?: string;
  /**
   * 标题三行：头 / 核心 / 次级。空字符串 = 该行不显示、不占位；
   * 三行都空则不画白色条带。渲染端、预览、安全区审计都用
   * `resolveTitleLayout` 规整，保证三处同源。
   */
  titleLines?: {
    head?: string;
    core?: string;
    sub?: string;
  };
  /** 次级行颜色（网页颜色框），缺省 / 非法回落橙色 #F28C28。 */
  titleSubColor?: string;
  /**
   * 标题白色条带的不透明度（网页「条带透明度」框）：0 = 全透明，1 = 全白
   * 实心，缺省 / 非法回落 titleLayout.ts 的 TITLE_BAND_OPACITY（0.4）。
   * 预览、安全区审计与成片都经 resolveTitleLayout 规整后读同一份 bandColor。
   */
  bandOpacity?: number | string;
  /**
   * 标题条带下方的附言，最多三行、右对齐、不在条带上；空行不占位。
   * 网页默认值：第一行「数据来源」，后两行留空由用户自行填写（时间等）。
   */
  postscript?: string[];
  /**
   * 附言三行与标题三行之间的间距（px，来自网页「与标题间隔距离」框）。
   * 缺省 / 非法回落 titleLayout.ts 的 POSTSCRIPT_GAP（默认 50）。
   */
  postscriptGap?: number | string;
  /**
   * 附言三行整体水平平移（px，来自网页「附言整体平移」框）：正数右移、负数
   * 左移；缺省 / 非法回落 titleLayout.ts 的 POSTSCRIPT_OFFSET_X（默认 5）。
   */
  postscriptOffsetX?: number | string;
  /**
   * 标题三行各自的字体大小（px，来自网页每行右侧的字号框）。
   * 按 head/core/sub 取值；缺省 / 非法回落 TITLE_UNIFORM_FONT。
   */
  titleFontSizes?: {
    head?: number | string;
    core?: number | string;
    sub?: number | string;
  };
  /**
   * 附言三行各自的字体大小（px，按原始行号）；缺省 / 非法回落
   * POSTSCRIPT_BASE_FONT。空行不占位，但字号仍按原始行号对应。
   */
  postscriptFontSizes?: (number | string)[];
  /**
   * 片头「单位」（2026-12-06）：「3 / 视频与 TTS 设置」里「输出文件名」上方
   * 新增的一栏，成片上是**附言下方蓝色海洋区域里独立的一行文字**（如
   * 「单位：人」）。留空 / 纯空白则不显示；显示时机与标题、附言完全一致
   * （开场出现、运镜到排名府时淡出、片尾不回来）。
   *
   * ⚠️ 它和下面的 `unit`（读数里每个府自己的「单位」列兜底值）**不是同一个
   * 东西**，不要混用：这个只上屏一次，那个跟着每个府的读数走。
   */
  unitOverlay?: string;
  /** 「单位」字体大小（px）；缺省 / 非法回落 22。显式填过则不再自动缩字。 */
  unitOverlayFontSize?: number | string;
  /** 「单位」左右平移（px），相对右对齐锚点；正数右移 / 负数左移，缺省 0。 */
  unitOverlayOffsetX?: number | string;
  /** 「单位」上下平移（px），相对附言最后一行底部；缺省 250，可填负数。 */
  unitOverlayOffsetY?: number | string;
  /**
   * 「单位」换行开关（2026-12-06）：网页文本框右侧下拉「不换行 / 换行」。
   * 缺省 / 非法 = `nowrap`（单行右对齐，逐帧不变）；`wrap` 时**只按从左到右
   * 第一个分隔符切一刀**（`/`、`／`、`:`、`：`、空白、`...`、`…`、`-`），最多
   * 2 行，第一刀之后的内容原样成一行、内部分隔符不再切；分隔符本身不显示，
   * 每行**仍右对齐**（右端齐平贴住 right 锚点），每行字号统一。
   */
  unitOverlayWrap?: 'nowrap' | 'wrap';
  unit?: string;
  locale: 'en' | 'th' | 'zh';
  rankings: RankingDatum[];
  introDuration?: number;
  finalHoldDuration?: number;
  audioSrc?: string;
  fps?: number;
  width?: number;
  height?: number;
  /** When present, the video timeline follows the real audio timeline exactly. */
  audioSegments?: AudioSegment[];
  /**
   * Static map framing. Evaluated once per video from the complete ranking set,
   * then held for every frame (see `src/framing/resolveViewport.ts`).
   */
  framing?: FramingOptions;
  /** Publishing platform; TikTok and 抖音 carry their own safe-area numbers. */
  platform?: SafePlatform;
  /**
   * The **publish description** (captions + hashtags), not the on-video
   * narration. Only its length matters here: it selects the short / medium /
   * long safe-area tier.
   */
  publishDescription?: string;
  /**
   * Safe area, already resolved from the platform config + description tier.
   *
   * The server resolves it once per job and writes it into the render props, so
   * the MP4, the browser preview and the generation log all use the very same
   * rectangles. When it is missing the render falls back to the built-in
   * defaults (short / default platform) — never to "no safe area at all".
   */
  safeArea?: SafeAreaResolution;
  /**
   * 手动微调：预览图里把某个府的读数拖动后记下的像素位移，键是 provinceId
   * （大写）。叠加在自动落位之上；超出 `MAX_MANUAL_OFFSET_PX` 的输入会被
   * 丢弃并回落到自动落位，所以渲染永远拿到的是可用的偏移。
   */
  labelOffsets?: Record<string, {dx: number; dy: number}>;
  /**
   * 4 分运镜：预览图里 4 个虚线框的像素矩形（坐标系 = 开场全图取景的
   * 1080×1920 stage），顺序固定为北部 / 东北部 / 中部 / 南部。
   * 只在 `cameraMode === 'quad'` 时生效；缺省时服务端按颜色区自动生成。
   */
  zoneRects?: Array<{x0: number; y0: number; x1: number; y1: number}>;
  /**
   * 4 分运镜的分区比例（宽:长），默认 `9:15`。写成 0:0 / 负数 / 非数字
   * 视为非法，此时解除比例锁定，4 个框的长宽可自由调整。
   */
  zoneRatio?: string;
  /**
   * 运镜类型：`whole` = 本次改动前的整体运镜（默认，全图 → 全部排名府中心
   * → 镜头固定）；`quad` = 4 分运镜（全图 → 逐个分区 → 片尾回全图）。
   * 注意与平台安全区的「四分区」无关，那是另一套 UI 预留区。
   */
  cameraMode?: 'whole' | 'quad';
  /**
   * 显示列：读数里除固定的两位排名编号外还要画哪几行。网页「1 / 排名数据」
   * 工具条的四个复选框直送这里，渲染端与 `/api/framing/preview` 都用
   * `resolveLabelLayout` 规整，预览与成片同源。缺省 = 泰文名 / 数值 / 单位，
   * 即改动前的三行版面（逐帧不变）。
   */
  displayColumns?: {
    provinceTh?: boolean;
    provinceEn?: boolean;
    value?: boolean;
    unit?: boolean;
  };
  /**
   * 读数字号倍率：网页「1 / 排名数据」工具条的数字框。1 = 原始大小（缺省，
   * 逐帧不变），2 = 放大一倍。整套标尺（字号 / 基线 / 文字块 / 行距 / 锚点）
   * 等比放大，预览、安全区审计与成片都读这一份（见 labelPlacement.ts）。
   */
  labelScale?: number | string;
  /**
   * 片尾整体图「不显示数值」（2026-12-07）：网页「1 / 排名数据」工具条的
   * 复选框。解说全部念完、镜头拉回整张泰国全图后，读数会一起回来停留到片尾；
   * 为 true 时那段只保留两位排名编号 + 府名做定位，隐藏数值 / 单位共用的
   * `value` 一行。逐个解说段、开场、4 分运镜分区镜头、TTS 播报全都不受影响；
   * 预览 SVG 仍画完整读数（要用来拖拽微调），只在取景信息里加提示。
   *
   * 缺省 / 非布尔 = false（片尾照常显示数值，逐帧不变）；网页复选框默认
   * 勾选，提交时明确带 true。规整与按行过滤见 labelPlacement.ts 的
   * `normalizeHideFinaleValues` / `visibleLabelLines`。
   */
  hideFinaleValues?: boolean;
  /**
   * 智能府级标签开关（两阶段，2026-12-09）：默认 false = 完全沿用旧落位，
   * 逐帧不变。打开后单府解说与片尾全图分别按 Polylabel + 两轮候选 +
   * 严格矩形覆盖检测重新落位；隐藏的列不占矩形空间，片尾隐藏数值时
   * 只剩两位编号，字号恒定、放不下按最小府外面积受控溢出。
   * 布局由服务端算好后放在 `smartLabelLayout`，渲染端只读不算。
   */
  smartLabels?: boolean;
  /** 服务端预计算的两阶段布局；字段缺席 / 脏数据一律回落到旧落位。 */
  smartLabelLayout?: SmartLabelLayout | null;
  /**
   * Development-only switch for the safe-area overlay. It is **never** written
   * into the production render props, so an exported MP4 can never contain the
   * debug mask, borders or coordinate labels.
   */
  debugSafeArea?: boolean;
};

export type ProvinceProperties = {
  provinceId: string;
  provinceEn: string;
  provinceTh: string;
  centroid?: [number, number];
};

export type ThailandGeoJson = FeatureCollection<Geometry, ProvinceProperties>;
