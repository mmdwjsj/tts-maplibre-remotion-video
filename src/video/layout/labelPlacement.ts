/**
 * 排名标签的落位算法。
 *
 * 2026-11-08：标签是不带卡片的纯文字，压在排名府身上；默认三行
 * （两位编号 / 泰文府名 / 数值）。2026-12-01 起「显示列」可追加英文名成第四行、
 * 也可取消任意可选行，行序列与文字块尺寸由 `resolveLabelLayout` 统一给出。
 * 唯一的定位铁律是：**名字那一行的视觉中心 = 府的中心**（加显示列之前的
 * 老逻辑：默认三行即「第二行泰文府名的视觉中心 = 府中心」）。显示列是多选、
 * 内容行数会变，`resolveLabelLayout` 按当前实际显示的行给出锚点：优先让
 * 「名字」（泰文名 / 英文名，都勾则取整体中心）压在府中心，名字一个都没勾时
 * 顺位让「数值行」压在府中心，只剩编号时落在编号行。对齐的是**内容里最有
 * 辨识度的那一行**，不是文字块的几何中心 —— 行紧凑上移后块中心会落在行间
 * 空白，读数看起来就不在府中间。默认三行锚点仍是 47.55px，与历史逐像素一致。
 * 水平方向所有行都用 `text-anchor: middle`，块的水平中点就是府包围盒中点。
 *
 * 早期版本用的是「文字块底边贴府中心线」（整块占住府上半部），小府（曼谷
 * 83×56px）装不下 102px 高的三行时会退化成「从府内上沿起排」，整块被推到府
 * 中心以下、溢出到府外的水面，看起来就像数据掉到海里去了。现在没有这条
 * 退化规则：对齐优先，块该溢出就对称地溢出，读数始终以府为中心。
 *
 * 所有读数**常驻**（解说往后走、前面的数字不撤），相邻小府的默认位会撞车：
 * 通过 `occupied` 传入先落位的标签矩形，撞车时在**上下各一个文字块高度**以内
 * 找一个完全不重叠的位置（取位移最小的那个），让不开就保持严格对齐、把
 * 重叠如实交给安全区审计。绝不再无限往下平移 —— 那是读数飘到海面上的原因。
 *
 * 2026-12-03 再加一条硬约束：避让候选必须让「目标行中心」留在**该府自己的
 * 投影包围盒**内。文字块可以对称地溢出府外，但中心不能离开府 —— 否则名次
 * 靠后、前面已有一堆常驻读数的府（实测第 10 名 TH-33）会被避让顶到府上方
 * 90 多像素，看起来就是「数据落在排名府外面」。这条约束与字号倍率无关
 * （中心 = hitY0 + hitAnchorY），所以 1×~4× 完全一致。
 *
 * 只保留两条必要的健壮性规则，它们不是第二套布局：
 *
 * 1. **水平 clamp**：府贴着核心区左右边时，文字块整体收进核心区，否则会
 *    被裁掉半个府名；
 * 2. **不要越出核心区**：府贴着核心区上/下沿时，文字块被推回核心区内。
 *
 * 另外右侧互动栏（头像 / 点赞 / 评论 / 收藏 / 分享）会挡住标签，所以与禁入区
 * 重叠时做**最小的水平左移**，仍然压在府上并尽量保持中心对齐；确实让不开
 * 时如实报 `KEEP_OUT_OVERLAP`，不静默隐藏。
 *
 * 模块零 import，保持可被 Node 类型擦除后直接执行。
 */

export type LabelRect = {x0: number; y0: number; x1: number; y1: number};

/* -------------------------------------------------------------------------- *
 * 排版标尺（设计画布像素；默认三行，四行时按 LINE_STEP 追加）
 *
 * 这是**唯一**一份字号/基线定义：渲染端 `ThailandMap`、安全区审计、以及网页
 * 预览图都从这里取值（预览通过 `/api/framing/preview` 的 `labelStyle` 拿到同一
 * 组数字），所以预览和成片不会出现「字号不一样」「行距不一样」。
 * -------------------------------------------------------------------------- */

/** 字号：编号行 / 泰文府名行 / 英文名行 / 数值行。 */
export const LABEL_FONT_SIZE = {rank: 18, name: 27, english: 20, value: 20} as const;
/** 默认三行基线（相对文字块顶部）：行间距按**字形空隙**调，不是按基线等差。 */
export const LABEL_BASELINE = {rank: 26, name: 57, value: 84} as const;
/** 字形视觉中心相对基线的比例（约 0.35em，泰文与拉丁文都够用）。 */
export const LABEL_CENTRE_RATIO = 0.35;
/** 文字块底色描边（halo），压在府色或浅色地图上都可读。 */
export const LABEL_HALO = {color: "#FFFFFF", width: 6} as const;
/** 标签文字块的包围尺寸：默认三行；行数变化时见 resolveLabelLayout。 */
export const LABEL_BOX = {width: 230, height: 92};
/**
 * 第二行（府名）的视觉中心距文字块顶部的像素。
 *
 * 由基线反推，不是手填：`57 − 27 × 0.35 ≈ 47.55`。纵向落位就是
 * `块顶 = 府中心 − 这个值`，即「府名中心 = 府中心」。
 */
export const LABEL_NAME_CENTER_Y =
  LABEL_BASELINE.name - LABEL_FONT_SIZE.name * LABEL_CENTRE_RATIO;
/**
 * 撞车避让时允许的最大纵向位移：一个文字块高度。
 *
 * 有界是关键 —— 旧实现撞车时逐级往下平移直到不重叠，相邻小府叠加后可以把
 * 读数推到府下方两百多像素的空白/海面上。
 */
export const MAX_AVOID_SHIFT_PX = LABEL_BOX.height;
/**
 * 手动微调（预览图拖拽）允许的最大位移，单轴像素。
 *
 * 只用来兜住「拖飞了」：超过这个距离的输入被视为误操作，直接回落到自动落位
 * （`isLabelOffsetUsable` 返回 false），所以 MP4 里不会出现读数被拖到画面另一头
 * 的情况。渲染端与服务端用的是同一个上限。
 */
export const MAX_MANUAL_OFFSET_PX = 150;
/** 文字块距核心区边缘的最小距离。 */
export const EDGE_MARGIN = 10;

export type LabelConflict = {
  code: "KEEP_OUT_OVERLAP" | "BOUNDS_OVERFLOW";
  detail: string;
  /** 冲突程度：与禁入区重叠的像素面积 + 越出核心区的像素面积（取整）。 */
  penaltyPx: number;
};

export type LabelPlacement = {
  /** 府的投影中心（文字块的水平基准），供调试与测试用。 */
  anchor: [number, number];
  /** 文字块左上角。 */
  panel: [number, number];
  /** 文字块矩形（可能按字号倍率放大），方便交给安全区审计。 */
  panelRect: LabelRect;
  /**
   * 落位参考矩形：与字号倍率无关，供调用方按名次顺序累积 `occupied`。
   * 避让尺度不能跟着倍率放大，否则相邻读数会被越推越远。
   */
  hitRect: LabelRect;
  /** 为了让开右侧互动栏而左移的像素（0 表示严格中心对齐）。 */
  keepOutShiftPx: number;
  /** 手动微调叠加的位移（预览图拖拽后才有），供调试与审计识别。 */
  manualOffset?: LabelOffset;
  /** 无法完全避开禁入区或越出核心区时给出可定位的问题；正常时为 null。 */
  conflict: LabelConflict | null;
};

export type PlaceLabelInput = {
  /** 府的投影包围盒：决定水平中心，以及文字块的上下基准。 */
  bounds: LabelRect;
  /** 文字允许区域（中间核心区）。 */
  panelBounds: LabelRect;
  box?: {width: number; height: number};
  /**
   * 对齐锚点：**府中心到文字块顶部的距离**，其值等于「对齐目标行（名字行，
   * 无名字则数值行）视觉中心」相对块顶的偏移。由 `resolveLabelLayout` 按当前
   * 显示列给出，于是 `块顶 = 府中心 − anchorY` 让目标行中心正好压在府中心。
   * 省略时回落到 `LABEL_NAME_CENTER_Y`（历史默认三行的泰文名行中心），旧调用
   * 逐像素不变。
   */
  anchorY?: number;
  /**
   * 落位参考尺寸与锚点：边界收进 / 避让 / 禁入区判断都按它算，**不随字号
   * 倍率放大**。由 `resolveLabelLayout` 按 1× 标尺 + 当前显示列给出；省略时
   * 回落到 `box` / `anchorY`（默认倍率下两者相同，逐像素不变）。
   */
  hitBox?: {width: number; height: number};
  hitAnchorY?: number;
  /** 右侧互动栏禁入区（已含额外间距）。null / 省略表示没有禁入区。 */
  keepOut?: LabelRect | null;
  /**
   * 已被前面标签占用的矩形（同一画面里先落位的那些）。所有读数常驻后，
   * 相邻小府的默认位会撞车：本标签在严格对齐的前提下，于上下各一个文字块
   * 高度内找完全不重叠的位置，取位移最小的那个。调用方必须按**固定顺序**
   * （名次先后）传入，渲染与预览审计才会得到同一份布局。
   */
  occupied?: LabelRect[];
};

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), max);

const overlapArea = (a: LabelRect, b: LabelRect): number => {
  const width = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const height = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return width > 0 && height > 0 ? width * height : 0;
};

const rectOf = (x: number, y: number, width: number, height: number): LabelRect => ({
  x0: x,
  y0: y,
  x1: x + width,
  y1: y + height,
});

/**
 * 计算文字块位置。
 *
 * 横向：府中心 = 文字块中心；靠边收进核心区；压到右侧互动栏时只做最小左移。
 * 纵向：块顶 = 府中心 − anchorY，而 anchorY 是目标行（名字 / 数值）视觉中心
 * 相对块顶的偏移，所以该行中心正好压在府中心。
 */
export const placeLabel = ({
  bounds,
  panelBounds,
  box = LABEL_BOX,
  anchorY = LABEL_NAME_CENTER_Y,
  hitBox,
  hitAnchorY,
  keepOut = null,
  occupied = [],
}: PlaceLabelInput): LabelPlacement => {
  const width = box.width;
  const height = box.height;
  // 落位决策一律用「与字号倍率无关」的参考矩形：倍率只让文字对称地变大，
  // 不参与边界收进 / 禁入区避让 / 相邻避让。否则倍率一大，460×184 甚至
  // 920×368 的块会把读数越推越远（用户反馈「倍率一改大，数据就偏离府」）。
  // 默认倍率下 hit 与真实块完全相同，落位逐像素不变。
  const hitW = hitBox?.width ?? width;
  const hitH = hitBox?.height ?? height;
  const hitA = hitAnchorY ?? anchorY;

  const cx = (bounds.x0 + bounds.x1) / 2;
  const cy = (bounds.y0 + bounds.y1) / 2;

  const minX = panelBounds.x0 + EDGE_MARGIN;
  const maxX = Math.max(minX, panelBounds.x1 - hitW - EDGE_MARGIN);
  const hitCentreX = cx - hitW / 2;
  let hitX0 = clamp(hitCentreX, minX, maxX);

  // 纵向只有一条规则：目标行（名字，无名字则数值行）的视觉中心 = 府的中心。
  // anchorY 由 resolveLabelLayout 按当前显示列算出 = 目标行中心相对块顶的偏移，
  // 默认三行时恰好等于 LABEL_NAME_CENTER_Y，即历史「泰文府名中心 = 府中心」。
  // 府再矮也不改基准，只在核心区边界上做 clamp。
  const minY = panelBounds.y0;
  const maxY = Math.max(minY, panelBounds.y1 - hitH);
  const hitCentreY = cy - hitA;
  const baseHitY = clamp(hitCentreY, minY, maxY);
  let hitY0 = baseHitY;

  // 读数常驻后相邻小府会撞车：在上下各一个参考块高度内找完全错开的位置，
  // 优先位移最小、其次重叠面积最小。尺度用 hitH（不随倍率变），避让位移
  // 因此不会随字号放大而膨胀；让不开就保持严格对齐，残余重叠交给审计。
  //
  // 硬约束：候选位置必须让目标行中心仍落在这个府的包围盒里。目标行中心 =
  // 候选块顶 + hitA（与倍率无关），文字块本身可以对称溢出府外，但中心一旦
  // 出府，读数就整体上飘/下坠到别的府或海面上。府贴核心区边被 clamp 时
  // baseHitY 可能本来就偏一点，它永远作为兜底候选保留（对齐优先于避让）。
  const staysOnProvince = (y: number): boolean => {
    const targetCentreY = y + hitA;
    return targetCentreY >= bounds.y0 && targetCentreY <= bounds.y1;
  };
  if (occupied.length > 0) {
    const candidates = new Set<number>([baseHitY]);
    for (const rect of occupied) {
      // 只有横向会撞上的块才需要用纵向错位来让开。
      if (rect.x1 <= hitX0 || rect.x0 >= hitX0 + hitW) continue;
      candidates.add(clamp(rect.y0 - hitH, minY, maxY));
      candidates.add(clamp(rect.y1, minY, maxY));
    }
    let best: {y: number; overlap: number; shift: number} | null = null;
    const maxShift = Math.max(MAX_AVOID_SHIFT_PX, hitH);
    for (const candidateY of candidates) {
      if (candidateY !== baseHitY && !staysOnProvince(candidateY)) continue;
      const shift = Math.abs(candidateY - baseHitY);
      if (shift > maxShift + 1e-9) continue;
      const panel = rectOf(hitX0, candidateY, hitW, hitH);
      const overlap = occupied.reduce((sum, rect) => sum + overlapArea(panel, rect), 0);
      if (
        !best ||
        overlap < best.overlap - 1e-9 ||
        (Math.abs(overlap - best.overlap) <= 1e-9 && shift < best.shift)
      ) {
        best = {y: candidateY, overlap, shift};
      }
    }
    if (best) hitY0 = best.y;
  }

  // 右侧互动栏：按参考矩形判断，只把文字块水平挪开最小的距离。
  let keepOutShiftPx = 0;
  if (keepOut) {
    const hitPanel = rectOf(hitX0, hitY0, hitW, hitH);
    if (overlapArea(hitPanel, keepOut) > 0) {
      const shifted = keepOut.x0 - hitW - EDGE_MARGIN;
      if (shifted >= minX) {
        keepOutShiftPx = Math.round(hitX0 - shifted);
        hitX0 = shifted;
      } else if (keepOut.x1 + EDGE_MARGIN + hitW <= panelBounds.x1) {
        keepOutShiftPx = Math.round(hitX0 - (keepOut.x1 + EDGE_MARGIN));
        hitX0 = keepOut.x1 + EDGE_MARGIN;
      }
      // 左右都让不开时保持中心对齐，交给下面的 conflict 如实报告。
    }
  }

  const hitRect = rectOf(hitX0, hitY0, hitW, hitH);
  // 把参考矩形上的位移搬回真实文字块：以「府中心 + 位移」为不动点，按真实
  // 块宽 / 真实锚点反推左上角。目标行中心 = 府中心 + 位移，而位移与倍率
  // 无关 —— 倍率再大，读数仍压在府上，只是字对称地变大。
  const dx = hitX0 - hitCentreX;
  const dy = hitY0 - hitCentreY;
  const x0 = cx + dx - width / 2;
  const y0 = cy + dy - anchorY;
  const panelRect = rectOf(x0, y0, width, height);

  // 冲突审计同样按参考矩形：放大字号是用户主动选择的视觉外扩，不该因此
  // 冒出一堆新的「越界」告警；1× 时 hitRect === panelRect，结论完全一致。
  const overflowPx = Math.max(
    panelBounds.x0 - hitRect.x0,
    hitRect.x1 - panelBounds.x1,
    panelBounds.y0 - hitRect.y0,
    hitRect.y1 - panelBounds.y1,
    0,
  );
  const keepOutArea = keepOut ? overlapArea(hitRect, keepOut) : 0;

  let conflict: LabelConflict | null = null;
  if (keepOutArea > 0 && keepOut) {
    const overlapWidth = Math.round(
      Math.min(hitRect.x1, keepOut.x1) - Math.max(hitRect.x0, keepOut.x0),
    );
    const overlapHeight = Math.round(
      Math.min(hitRect.y1, keepOut.y1) - Math.max(hitRect.y0, keepOut.y0),
    );
    conflict = {
      code: "KEEP_OUT_OVERLAP",
      penaltyPx: Math.round(keepOutArea),
      detail:
        `排名文字仍与右侧互动栏禁入区重叠 ${Math.max(0, overlapWidth)}x${Math.max(
          0,
          overlapHeight,
        )}px（文字 x ${Math.round(hitRect.x0)}~${Math.round(hitRect.x1)}, ` +
        `y ${Math.round(hitRect.y0)}~${Math.round(hitRect.y1)}；` +
        `禁入区 x ${Math.round(keepOut.x0)}~${Math.round(keepOut.x1)}, ` +
        `y ${Math.round(keepOut.y0)}~${Math.round(keepOut.y1)}），` +
        `核心区宽 ${Math.round(panelBounds.x1 - panelBounds.x0)}px、文字宽 ${hitW}px，左右都已让不开`,
    };
  } else if (overflowPx > 0) {
    conflict = {
      code: "BOUNDS_OVERFLOW",
      penaltyPx: Math.round(overflowPx),
      detail:
        `排名文字越出中间核心内容区（文字 x ${Math.round(hitRect.x0)}~${Math.round(
          hitRect.x1,
        )}, y ${Math.round(hitRect.y0)}~${Math.round(hitRect.y1)}；` +
        `核心区 x ${Math.round(panelBounds.x0)}~${Math.round(panelBounds.x1)}, ` +
        `y ${Math.round(panelBounds.y0)}~${Math.round(panelBounds.y1)}）`,
    };
  }

  return {
    anchor: [cx, cy],
    panel: [x0, y0],
    panelRect,
    hitRect,
    keepOutShiftPx,
    conflict,
  };
};

/** 安全区审计用：文字块是否完整落在中间核心内容区内。 */
export const labelFitsBounds = (
  placement: LabelPlacement,
  bounds: LabelRect,
): boolean =>
  placement.panelRect.x0 >= bounds.x0 &&
  placement.panelRect.y0 >= bounds.y0 &&
  placement.panelRect.x1 <= bounds.x1 &&
  placement.panelRect.y1 <= bounds.y1;

/** 文字块宽度 / 高度，供调用方做布局判断。 */
export const labelBoxSize = (box = LABEL_BOX): {width: number; height: number} => ({
  width: box.width,
  height: box.height,
});

/** 标签矩形面积（诊断用）。 */
export const labelRectArea = (rect: LabelRect): number =>
  Math.max(0, rect.x1 - rect.x0) * Math.max(0, rect.y1 - rect.y0);

/* -------------------------------------------------------------------------- *
 * 手动微调（预览图里用鼠标拖动读数）
 *
 * 手动偏移是**叠加在自动落位结果之上**的像素位移：先按「府名中心 = 府中心」
 * 算好，再加 (dx, dy)。这样拖一格就是一格，不会因为重新走一遍避让而跳位。
 *
 * 上限 `MAX_MANUAL_OFFSET_PX` 是硬约束：拖过界（误操作、拖飞了）时校验直接
 * 判否，读数回落到自动落位——预览页会把方块弹回原位，成片也照同一规则，
 * 不可能出现「读数被拖到画面另一头」的视频。
 * -------------------------------------------------------------------------- */

export type LabelOffset = {dx: number; dy: number};
/** 以 provinceId（大写）为键的手动偏移表。 */
export type LabelOffsetMap = Record<string, LabelOffset>;

/** 偏移是否可用：有限数、单轴不超过 {@link MAX_MANUAL_OFFSET_PX}。 */
export const isLabelOffsetUsable = (offset: unknown): offset is LabelOffset => {
  if (!offset || typeof offset !== "object") return false;
  const {dx, dy} = offset as LabelOffset;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return false;
  return Math.abs(dx) <= MAX_MANUAL_OFFSET_PX && Math.abs(dy) <= MAX_MANUAL_OFFSET_PX;
};

/** 规整成整数偏移；不可用时返回 null（= 回到自动落位）。 */
export const normalizeLabelOffset = (offset: unknown): LabelOffset | null => {
  if (!isLabelOffsetUsable(offset)) return null;
  return {dx: Math.round(offset.dx), dy: Math.round(offset.dy)};
};

/**
 * 规整整张偏移表：键统一大写、去掉不可用项与零位移项。
 * 服务端（预览/生成）与渲染端都用这一份，所以「拖过界就回原位」两边一致。
 */
export const normalizeLabelOffsetMap = (raw: unknown): LabelOffsetMap => {
  const out: LabelOffsetMap = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const id = String(key ?? "").trim().toUpperCase();
    if (!id) continue;
    const offset = normalizeLabelOffset(value);
    if (!offset) continue;
    if (offset.dx === 0 && offset.dy === 0) continue;
    out[id] = offset;
  }
  return out;
};

/** 把手动偏移叠到自动落位结果上；无效偏移原样返回（自动落位）。 */
export const applyLabelOffset = (
  placement: LabelPlacement,
  offset: unknown,
): LabelPlacement => {
  const delta = normalizeLabelOffset(offset);
  if (!delta || (delta.dx === 0 && delta.dy === 0)) return placement;
  const rect = placement.panelRect;
  const hit = placement.hitRect;
  return {
    ...placement,
    panel: [placement.panel[0] + delta.dx, placement.panel[1] + delta.dy],
    panelRect: {
      x0: rect.x0 + delta.dx,
      y0: rect.y0 + delta.dy,
      x1: rect.x1 + delta.dx,
      y1: rect.y1 + delta.dy,
    },
    // 参考矩形也要跟着手动位移平移：审计用的是它，拖拽后的越界必须如实报出。
    hitRect: {
      x0: hit.x0 + delta.dx,
      y0: hit.y0 + delta.dy,
      x1: hit.x1 + delta.dx,
      y1: hit.y1 + delta.dy,
    },
    manualOffset: delta,
  };
};

/* -------------------------------------------------------------------------- *
 * 显示列（1 / 排名数据 · 工具条）
 *
 * 读数最多四行：两位编号（排名编号，永远在）/ 英文名 / 泰文名 / 数值+单位。
 * 四个开关在 `normalizeDisplayColumns` 里规整，`resolveLabelLayout` 给出真正
 * 要画的行与文字块高度，`buildLabelText` 给出每行文本 —— 渲染端、服务端预览
 * 与安全区审计都调这三份纯函数，所以「预览看到的」和「MP4 里的」一字不差。
 *
 * 默认（泰文名 / 数值 / 单位）时行序列恰好是历史的三行，基线仍是
 * 26 / 57 / 84、块高仍是 92px、锚点仍是 47.55px —— 即**默认成片逐帧不变**。
 * 取消的列不占空行：剩下的行按 26 → 57 → 84 → 111 紧凑上移。
 *
 * 锚点 = **对齐目标行的视觉中心相对块顶的偏移**（行中心 = 基线 − 字号 × 0.35）：
 * 优先「名字」行（泰文名 / 英文名都勾则取两行整体中心），名字一个都没勾时
 * 顺位取「数值」行，只剩编号时取编号行。`块顶 = 府中心 − 锚点` 让目标行中心
 * 压在府中心，默认三行精确回到 47.55px。不能对齐「文字块几何中心」：行紧凑
 * 上移后块中心落在行间空白，只勾「数值」(2 行/65px) 时数值行会偏下约 16px
 * —— 正是「数据不在排名府中间」的原因。
 * -------------------------------------------------------------------------- */

/* -------------------------------------------------------------------------- *
 * 读数字号倍率（网页「1 / 排名数据」工具条）
 *
 * 放大读数时只把 `LABEL_FONT_SIZE` 翻倍会和版面脱节：行距仍是 27px 而字号变成
 * 54px，行会叠在一起，230×92 的文字块也装不下，名字中心锚点同样会对不上。
 * 所以倍率统一作用在**整套标尺**上 —— 字号 / 基线 / 文字块 / 行距 / 名字中心 /
 * 避让上限等比放大，版式不变，`块顶 = 府中心 − anchorY` 依旧成立。
 *
 * 内部默认 1：既有成片逐像素不变、全部既有断言不变。网页默认填 2 即放大一倍，
 * 需要调回原始大小把它改成 1 即可。
 * -------------------------------------------------------------------------- */
export const DEFAULT_LABEL_SCALE = 1;
export const LABEL_SCALE_MIN = 0.5;
export const LABEL_SCALE_MAX = 4;

/** 倍率规整：非法 / 非正值回落 1，夹到 [0.5, 4]，最多两位小数。 */
export const normalizeLabelScale = (raw: unknown): number => {
  const n = typeof raw === "number" ? raw : Number(String(raw ?? "").trim());
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_LABEL_SCALE;
  const clamped = Math.min(LABEL_SCALE_MAX, Math.max(LABEL_SCALE_MIN, n));
  return Math.round(clamped * 100) / 100;
};

export type ScaledLabelMetrics = {
  scale: number;
  font: {rank: number; name: number; english: number; value: number};
  baseline: {rank: number; name: number; value: number};
  box: {width: number; height: number};
  minBoxHeight: number;
  lineStep: number;
  nameCenterY: number;
  maxAvoidShift: number;
};

/** 按倍率等比放大整套标尺；默认 1 时与原常量逐值一致。 */
export const scaledLabelMetrics = (rawScale?: unknown): ScaledLabelMetrics => {
  const scale = normalizeLabelScale(rawScale);
  const k = (n: number): number => Math.round(n * scale * 100) / 100;
  return {
    scale,
    font: {
      rank: k(LABEL_FONT_SIZE.rank),
      name: k(LABEL_FONT_SIZE.name),
      english: k(LABEL_FONT_SIZE.english),
      value: k(LABEL_FONT_SIZE.value),
    },
    baseline: {
      rank: k(LABEL_BASELINE.rank),
      name: k(LABEL_BASELINE.name),
      value: k(LABEL_BASELINE.value),
    },
    box: {width: k(LABEL_BOX.width), height: k(LABEL_BOX.height)},
    minBoxHeight: k(38),
    lineStep: k(LINE_STEP),
    nameCenterY: k(LABEL_NAME_CENTER_Y),
    maxAvoidShift: k(MAX_AVOID_SHIFT_PX),
  };
};

export type DisplayColumnKey = "provinceTh" | "provinceEn" | "value" | "unit";
export type DisplayColumns = Record<DisplayColumnKey, boolean>;

export const DEFAULT_DISPLAY_COLUMNS: DisplayColumns = {
  provinceTh: true,
  provinceEn: false,
  value: true,
  unit: true,
};

const DISPLAY_COLUMN_KEYS: DisplayColumnKey[] = [
  "provinceTh",
  "provinceEn",
  "value",
  "unit",
];

/** 缺省 / 非布尔值一律回落到默认；前端只上送勾选状态，服务端再规整一次。 */
export const normalizeDisplayColumns = (raw: unknown): DisplayColumns => {
  const source =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out = {} as DisplayColumns;
  for (const key of DISPLAY_COLUMN_KEYS) {
    out[key] =
      typeof source[key] === "boolean"
        ? (source[key] as boolean)
        : DEFAULT_DISPLAY_COLUMNS[key];
  }
  return out;
};

export type LabelLineKey = "rank" | "provinceEn" | "provinceTh" | "value";
export type LabelLine = {
  key: LabelLineKey;
  /** 相对文字块顶部的基线。 */
  baseline: number;
  fontSize: number;
};
export type LabelLayout = {
  lines: LabelLine[];
  /** 文字块包围尺寸（按倍率放大）：行数越多越高，交给渲染端画文字。 */
  box: {width: number; height: number};
  /** 对齐锚点（按倍率放大）：目标行视觉中心到块顶的距离，保证该行压在府中心。 */
  anchorY: number;
  /**
   * 落位参考尺寸 / 锚点：恒按 1× 标尺 + 当前显示列算出，**与字号倍率无关**。
   * `placeLabel` 的所有边界收进 / 避让 / 禁入区判断都用它，于是放大字号只让
   * 文字对称变大，不会把读数推离府中心。倍率 1 时与 box / anchorY 完全相同。
   */
  hitBox: {width: number; height: number};
  hitAnchorY: number;
};

const LINE_STEP = LABEL_BASELINE.value - LABEL_BASELINE.name; // 27

const fontSizeFor = (key: LabelLineKey, m: ScaledLabelMetrics): number => {
  if (key === "rank") return m.font.rank;
  if (key === "provinceTh") return m.font.name;
  if (key === "provinceEn") return m.font.english;
  return m.font.value;
};

/** 一行文字的视觉中心（相对块顶）：基线 − 字号 × 0.35，与 LABEL_NAME_CENTER_Y 同口径。 */
const lineCentreY = (line: LabelLine): number =>
  line.baseline - line.fontSize * LABEL_CENTRE_RATIO;

/**
 * 对齐锚点 = 「对齐目标行」的视觉中心相对块顶的偏移。目标行按优先级取：
 * 名字行（泰文名 / 英文名，都显示则取两行整体中心） → 数值行 → 编号行。
 * 这是加显示列之前「第二行泰文府名中心 = 府中心」的推广：把显示内容看成一个
 * 整体，让最有辨识度的那部分压在府中心；`块顶 = 府中心 − 锚点` 于是成立。
 * 绝不能用「文字块的几何中心」——紧凑上移后块中心落在行间空白，读数会偏。
 */
const resolveAnchorY = (lines: LabelLine[]): number => {
  const names = lines.filter(
    (line) => line.key === "provinceTh" || line.key === "provinceEn",
  );
  const values = lines.filter((line) => line.key === "value");
  const ranks = lines.filter((line) => line.key === "rank");
  const target = names.length ? names : values.length ? values : ranks;
  const centres = target.map(lineCentreY);
  return (Math.min(...centres) + Math.max(...centres)) / 2;
};

/** 按给定标尺 + 显示列算出一组行 / 块 / 锚点（供放大版与 1× 参考版复用）。 */
const buildLayout = (
  c: DisplayColumns,
  m: ScaledLabelMetrics,
): Pick<LabelLayout, "lines" | "box" | "anchorY"> => {
  const keys: LabelLineKey[] = ["rank"];
  if (c.provinceEn) keys.push("provinceEn");
  if (c.provinceTh) keys.push("provinceTh");
  // 「数值」和「单位」共用第四行：任一勾选就画，都不勾则整行消失。
  if (c.value || c.unit) keys.push("value");
  const baselines = [
    m.baseline.rank,
    m.baseline.name,
    m.baseline.value,
    m.baseline.value + m.lineStep,
  ];
  const lines: LabelLine[] = keys.map((key, index) => ({
    key,
    baseline: baselines[index],
    fontSize: fontSizeFor(key, m),
  }));
  const box = {
    width: m.box.width,
    height: Math.max(
      m.minBoxHeight,
      m.box.height + (lines.length - 3) * m.lineStep,
    ),
  };
  return {lines, box, anchorY: resolveAnchorY(lines)};
};

export const resolveLabelLayout = (
  columns?: unknown,
  rawScale?: unknown,
): LabelLayout => {
  const c = normalizeDisplayColumns(columns);
  // 放大版：字号 / 基线 / 块 / 锚点等比放大，只负责「画多大」。
  const scaled = buildLayout(c, scaledLabelMetrics(rawScale));
  // 参考版：固定 1× 标尺，负责「落在哪」。显示列变化仍会改变参考块高，
  // 但字号倍率变化不再改变任何落位决策 —— 读数始终压在府中心。
  const hit = buildLayout(c, scaledLabelMetrics(DEFAULT_LABEL_SCALE));
  // 默认（倍率 1、三行）时锚点恰是 47.55 = LABEL_NAME_CENTER_Y，历史版面
  // 一格不动；倍率 ≠1 时放大版锚点仍由实际行的视觉中心反推。
  return {...scaled, hitBox: hit.box, hitAnchorY: hit.anchorY};
};

/* -------------------------------------------------------------------------- *
 * 片尾整体图「不显示数值」（网页「1 / 排名数据」工具条的开关，2026-12-07）
 *
 * 解说全部念完、镜头拉回整张泰国全图后（渲染端 `frame >= finaleAt`，即
 * `inFinale`），十个排名府的读数会一起回来并停留到片尾。这个开关让那一段
 * **只保留两位排名编号 + 府名做定位**，隐藏「数值 / 单位」那一行。
 *
 * 为什么只藏 `value` 一行就够：`buildLabelText` 把数值与单位拼成同一个
 * `value` 字符串，`buildLayout` 里 `c.value || c.unit` 才 push 出 `"value"`
 * 这一行 —— 数值和单位本来就是同一行。所以隐藏它 = 同时不画数值和单位，
 * 而 `rank` / `provinceTh` / `provinceEn` 三行照常。
 *
 * ⚠️ 只在**画文字**时按行过滤，绝不改 `resolveLabelLayout` / `placeLabel`：
 * 片尾与逐个解说段共用同一份 `placements`（按名次顺序一次算好），改行序列
 * 会连带改块高 / 锚点 / 避让，读数会跳位。这里跳过一行 `<text>`，编号与府名
 * 仍落在原来的像素上；逐个解说段（inFinale=false）与开关关闭时逐帧不变。
 *
 * 预览 SVG 是静态落位图、还要用来拖拽微调读数，所以按用户拍板**仍画完整
 * 读数**，只在取景信息里加一行提示；这里不参与预览绘制。
 * -------------------------------------------------------------------------- */

/** 片尾开关字段缺省值：字段缺席时片尾照常显示数值（逐帧不变，见下方规整）。 */
export const DEFAULT_HIDE_FINALE_VALUES = false;

/** 片尾整体图要隐藏的行：数值与单位共用 `value` 这一行。 */
export const FINALE_HIDDEN_LINE_KEYS: readonly LabelLineKey[] = ["value"];

/**
 * 规整「片尾不显示数值」开关：只认真正的布尔值，其余（缺省 / 字符串 /
 * 数字 / null）一律回落 `DEFAULT_HIDE_FINALE_VALUES`（= 显示，逐帧不变）。
 *
 * 网页复选框默认勾选 = 隐藏，提交时明确带上 `hideFinaleValues: true`，所以
 * 从网页生成的成片默认片尾干净；而老 render props / 不带该字段的请求仍保持
 * 旧效果，符合项目一贯的「字段缺席逐帧不变」。
 */
export const normalizeHideFinaleValues = (raw: unknown): boolean =>
  typeof raw === "boolean" ? raw : DEFAULT_HIDE_FINALE_VALUES;

/** 一行读数在当前帧是否要画：只在片尾 + 开关打开时隐去数值/单位行。 */
export const isLabelLineVisible = (
  key: LabelLineKey,
  inFinale: boolean,
  hideFinaleValues: boolean,
): boolean =>
  !(
    inFinale &&
    hideFinaleValues &&
    FINALE_HIDDEN_LINE_KEYS.includes(key)
  );

/**
 * 返回当前帧真正要画的行（保持原顺序 / 原 baseline，只是少一行）。
 * 渲染端、静态断言与测试共用这一份口径；非片尾或开关关闭时原样返回。
 */
export const visibleLabelLines = (
  lines: LabelLine[],
  inFinale: boolean,
  hideFinaleValues: boolean,
): LabelLine[] =>
  inFinale && hideFinaleValues
    ? lines.filter((line) => !FINALE_HIDDEN_LINE_KEYS.includes(line.key))
    : lines;

/**
 * 排名数值显示为文本时允许的最多小数位。
 *
 * `Number.prototype.toLocaleString()` 不传 options 时按 Intl.NumberFormat 默认
 * `maximumFractionDigits: 3` 格式化 —— 这就是「数值只允许 3 位小数」的根源：
 * 输入 0.12345678 会显示成 0.123。2026-12-06 放开到 7 位。
 *
 * 只设 maximum、不设 minimum：整数与短小数保持原样（850 仍是 "850"、
 * 1,797,293 仍是 "1,797,293"），不会补成 850.0000000；超过 7 位的按 Intl
 * 规则四舍五入。改动前 3 位以内的数据输出逐字符不变。
 */
export const VALUE_MAX_FRACTION_DIGITS = 7;

/** 千分位 + 最多 7 位小数；渲染端 / 预览 / 解说词共用，保证一字不差。 */
export const formatRankingValue = (value: unknown): string => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return String(value ?? "");
  // 显式 en-US：服务端与浏览器运行时 locale 可能不同，固定后千分位与小数点
  // 始终一致；对 3 位以内的旧数据输出与从前逐字符相同。
  return numeric.toLocaleString("en-US", {
    maximumFractionDigits: VALUE_MAX_FRACTION_DIGITS,
  });
};

export type LabelTextRow = {
  rank: number | string;
  provinceEn?: string;
  provinceTh?: string;
  value?: number | string;
  valueLabel?: string;
  /** 行级单位；为空时才回退到项目级 `fallbackUnit`。 */
  unit?: string;
};

/**
 * 读数第 1 行的排名编号（2026-12-07：去掉英文 NO 与随后的点号，只留两位数字）。
 *
 * ⚠️ 只作用于**画面显示**。TTS 播报文案在 `src/timeline/narration.ts` 里是
 * 独立的 `Rank ${rank}: ...`，不读这里，所以去掉前缀不影响「原来怎么播的」。
 * 渲染端、服务端预览与网页预览共用这一份，避免三处各写一遍。
 */
export const formatRankLabel = (rank: unknown): string =>
  String(rank).padStart(2, "0");

/** 与渲染端 / 预览端同一口径拼出每行文本。 */
export const buildLabelText = (
  row: LabelTextRow,
  columns: unknown,
  fallbackUnit?: unknown,
): Record<LabelLineKey, string> => {
  const c = normalizeDisplayColumns(columns);
  const valueText = row.valueLabel ?? formatRankingValue(row.value);
  const unitText = String(row.unit ?? fallbackUnit ?? "").trim();
  const pieces: string[] = [];
  if (c.value) pieces.push(String(valueText));
  if (c.unit && unitText) pieces.push(unitText);
  return {
    rank: formatRankLabel(row.rank),
    provinceEn: String(row.provinceEn ?? "").trim(),
    provinceTh: String(row.provinceTh ?? "").trim(),
    value: pieces.join(" ").trim(),
  };
};
