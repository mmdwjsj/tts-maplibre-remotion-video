import "./tts/load-env.mjs";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createTtsRegistry } from "./tts/engine-registry.mjs";
import { loadTtsConfig } from "./tts/log-config.mjs";
import { loadSafeAreaConfig } from "./safearea/load-safe-area-config.mjs";
import {
  normalizeTtsRequest,
  normalizeUnifiedTtsRequest,
} from "./tts/request.mjs";
import { validateTtsRequest } from "./tts/validation.mjs";
import { computeSmartLayout } from "../labels/smart-layout.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const generatedDir = path.join(root, "out", "generated");
const remotionCli = path.join(
  root,
  "node_modules",
  "@remotion",
  "cli",
  "remotion-cli.js",
);
fs.mkdirSync(generatedDir, { recursive: true });

const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mp4": "video/mp4",
  ".wav": "audio/wav",
  ".png": "image/png",
  ".css": "text/css",
  // Kanit 标题字体：网页预览与 Remotion 静态资源都从 public/fonts 读。
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
};
const json = (res, status, value) => {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
};
const jsonError = (res, error) =>
  json(res, error.statusCode || 500, {
    error: { code: error.code || "TTS_ERROR", message: error.message },
    message: error.message,
  });
const safeName = (value) =>
  String(value || "")
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 100) || "thailand-ranking";

const DEFAULT_RESOLUTION = { width: 1080, height: 1920 };
// H.264 requires even dimensions.
const toEven = (value) => (value % 2 === 0 ? value : value + 1);
const parseResolution = (value) => {
  const match = /^(\d{3,4})\s*[x×]\s*(\d{3,4})$/.exec(String(value ?? "").trim());
  if (!match) return DEFAULT_RESOLUTION;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width < 240 || height < 240 || width > 4096 || height > 4096) {
    return DEFAULT_RESOLUTION;
  }
  return { width: toEven(width), height: toEven(height) };
};

const run = (command, args, timeoutMs = 0) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, cwd: root });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = timeoutMs
      ? setTimeout(() => {
          if (settled) return;
          settled = true;
          child.kill();
          reject(
            new Error(
              `${path.basename(command)} timed out after ${timeoutMs}ms`,
            ),
          );
        }, timeoutMs)
      : null;
    child.stdout.on("data", (data) => (stdout += data));
    child.stderr.on("data", (data) => (stderr += data));
    child.on("error", (error) => {
      if (!settled) {
        settled = true;
        if (timer) clearTimeout(timer);
        reject(error);
      }
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      code === 0
        ? resolve(stdout.trim())
        : reject(
            new Error(
              stderr.trim() || `${path.basename(command)} exited ${code}`,
            ),
          );
    });
  });

const runPowerShell = (script, args = [], timeoutMs = 0) =>
  run(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, ...args],
    timeoutMs,
  );
const { config: ttsConfig, configPath: ttsConfigPath } = loadTtsConfig(root);

const ttsRegistry = createTtsRegistry({
  run,
  runPowerShell,
  root,
  remotionCli,
  config: ttsConfig,
});

/**
 * The static framing algorithm lives in `src/framing/resolveViewport.ts` and is
 * loaded by the render pipeline. The dev server loads the very same module (Node
 * executes TypeScript directly here) so the preview, the generation log and the
 * MP4 all use one implementation. If the running Node cannot execute TypeScript,
 * framing simply degrades: generation still works, only the preview endpoint and
 * the framing log report the limitation.
 */
let framingModule = null;
try {
  framingModule = await import("../src/framing/resolveViewport.ts");
} catch (error) {
  console.warn(
    `[framing] 无法加载 TypeScript 取景模块，预览取景与取景日志不可用：${error.message}`,
  );
}

/**
 * 4 分运镜的分区映射、比例规整与默认框。和取景模块一样由预览 / 生成 / 成片
 * 共用同一份实现，避免预览里拖好的框在 MP4 里变成另一套值。
 */
let quadCameraModule = null;
try {
  quadCameraModule = await import("../src/framing/quadCamera.ts");
} catch (error) {
  console.warn(`[quad] 无法加载 4 分运镜模块，运镜类型将固定为整体：${error.message}`);
}

let provinceAuditModule = null;
try {
  provinceAuditModule = await import("../src/data/provinceAudit.ts");
} catch (error) {
  console.warn(
    `[data] 无法加载府名校验模块，provinceId 与名称一致性检查不可用：${error.message}`,
  );
}

/**
 * TikTok / 抖音 UI 安全区。配置来自 `src/config/safe-area.config.json`（可用
 * `SAFE_AREA_CONFIG_PATH` 或 `config/safe-area.config.json` 覆盖），计算逻辑
 * 来自 `src/safearea/safeArea.ts` —— 与渲染端**同一份**实现，所以预览、日志
 * 和成片不会算出三套不同的边距。模块加载失败时退回内置默认值并告警。
 */
let safeAreaModule = null;
try {
  safeAreaModule = await import("../src/safearea/safeArea.ts");
} catch (error) {
  console.warn(
    `[safe-area] 无法加载安全区模块，将退回内置默认值：${error.message}`,
  );
}

/** 智能标签（两阶段）共享口径：开关规整 / 视口选择 / 类型定义。 */
let smartLabelLayoutModule = null;
try {
  smartLabelLayoutModule = await import(
    "../src/video/layout/smartLabelLayout.ts"
  );
} catch (error) {
  console.warn(
    `[smart-labels] 无法加载共享布局模块，开关规整走内联兜底：${error.message}`,
  );
}

/** 标签落位算法（与 `ThailandMap` 用的是同一个模块，不是复制品）。 */
let labelPlacementModule = null;
try {
  labelPlacementModule = await import("../src/video/layout/labelPlacement.ts");
} catch (error) {
  console.warn(
    `[safe-area] 无法加载标签落位模块，标签落位审计不可用：${error.message}`,
  );
}

/**
 * 排名数值 → 展示文本：千分位 + 最多 7 位小数。
 *
 * `toLocaleString()` 不带 options 只有 3 位小数（`0.12345678` 会变成 `0.123`），
 * 2026-12-06 起统一走共享模块的 `formatRankingValue`；模块加载失败时内联
 * 同款 options 兜底，预览读数与 TTS 兜底文案仍与成片一字不差。
 */
const formatRankingValue = (value) =>
  labelPlacementModule
    ? labelPlacementModule.formatRankingValue(value)
    : Number(value).toLocaleString("en-US", {maximumFractionDigits: 7});

/** 标题三行 / 附言三行的共享排版：预览下发与成片、审计同一份数值。 */
let titleLayoutModule = null;
try {
  titleLayoutModule = await import("../src/video/layout/titleLayout.ts");
} catch (error) {
  console.warn(`[title] 无法加载标题排版模块，标题预览将退回单文本：${error.message}`);
}

/**
 * 视觉主题：预览页要画和成片一模一样的读数，文字颜色必须来自同一份主题，
 * 否则网页上「深墨绿 + 白描边」和 MP4 里的颜色会悄悄分叉。
 */
let themeModule = null;
try {
  themeModule = await import("../src/config/theme.ts");
} catch (error) {
  console.warn(`[theme] 无法加载主题模块，预览读数退回内置墨绿色：${error.message}`);
}

const {
  config: safeAreaConfig,
  configPath: safeAreaConfigPath,
  warning: safeAreaConfigWarning,
} = loadSafeAreaConfig(root);
if (safeAreaConfigWarning) {
  console.warn(`[safe-area] ${safeAreaConfigWarning}`);
} else {
  console.log(`[safe-area] 配置 ${safeAreaConfigPath}`);
}

/**
 * The narration module turns the ranking table into the lines the engine speaks
 * and locates the rank/name boundary inside each of them. The timeline is split
 * on exactly those boundaries, so the map lights a province the moment the voice
 * reaches its name.
 */
let narrationModule = null;
try {
  narrationModule = await import("../src/timeline/narration.ts");
} catch (error) {
  console.warn(
    `[timeline] 无法加载旁白拆分模块，将退回按名次/府名固定比例拆分：${error.message}`,
  );
}

/**
 * The timeline module owns the intro camera window (start delay + landing beat),
 * so the audit file written below reports exactly what the renderer will do
 * instead of a second, hand-copied rule. Falls back to the documented default if
 * the TypeScript module cannot be loaded.
 */
let timelineModule = null;
try {
  timelineModule = await import("../src/timeline/buildTimeline.ts");
} catch (error) {
  console.warn(
    `[timeline] 无法加载时间轴模块，运镜窗口将使用内置默认值：${error.message}`,
  );
}
const CAMERA_START_DELAY_SECONDS =
  timelineModule?.CAMERA_START_DELAY_SECONDS ?? 0.5;
const CAMERA_END_SECONDS = timelineModule?.CAMERA_END_SECONDS ?? null;

let provinceGeoJson = null;
try {
  provinceGeoJson = JSON.parse(
    fs.readFileSync(
      path.join(root, "src", "data", "thailand-provinces.geo.json"),
      "utf8",
    ),
  );
} catch (error) {
  console.warn(
    `[data] 无法读取行政区域边界数据，取景预览与名称校验不可用：${error.message}`,
  );
}

/**
 * Resolves the static viewport for one job and prints the generation log:
 * framing mode, centre, zoom, coverage and — explicitly — every ranking region
 * that ended up outside the frame.
 */
const resolveFraming = (rankings, framing, safeArea) => {
  if (!framingModule || !provinceGeoJson) return null;
  const viewport = framingModule.resolveViewport(
    provinceGeoJson,
    (Array.isArray(rankings) ? rankings : []).map((row) => row?.provinceId),
    framing,
    framingModule.MAP_STAGE,
    // The platform safe area is resolved by `src/safearea/safeArea.ts`; it only
    // supplies the fit/label rectangles, it never adds per-frame motion.
    safeArea
      ? {
          mapRect: safeArea.mapRect,
          labelRect: safeArea.labelRect,
          keepOutRect: safeArea.interactiveGapRect,
        }
      : undefined,
  );
  framingModule
    .describeViewport(viewport)
    .forEach((line) =>
      line.startsWith("警告：")
        ? console.warn(`[framing] ${line}`)
        : console.log(`[framing] ${line}`),
    );
  return viewport;
};

/**
 * Checks every row's `provinceId` against the name that row carries.
 *
 * The renderer keys off `provinceId` on purpose (province names are unreliable),
 * so a row that *names* one province while *pointing* at another lights up the
 * wrong shape and looks like a map bug. This is the check that catches it before
 * a render ships, and it reverse-looks-up the id the name implies.
 */
const auditProvinces = (rankings) => {
  if (!provinceAuditModule || !provinceGeoJson) return null;
  const audit = provinceAuditModule.auditRankings(provinceGeoJson, rankings);
  audit.warnings.forEach((line) => console.warn(`[data] ${line}`));
  if (!audit.warnings.length) {
    console.log(
      `[data] provinceId 与府名一致（${audit.checked}/${audit.total} 行可比对）`,
    );
  }
  return audit;
};

/**
 * Resolves the platform UI safe area for one job and writes the log.
 *
 * The platform and the **publish description** come straight from the request;
 * the description only ever picks a tier (short / medium / long) — it is not the
 * on-video narration, and the video never re-flows its own text because the
 * caption got longer.
 */
const resolveSafeAreaFor = (body, { silent = false } = {}) => {
  if (!safeAreaModule) return null;
  const resolution = safeAreaModule.resolveSafeArea(safeAreaConfig, {
    platform: body?.platform,
    description: body?.publishDescription,
    // 四个分区的四条边界 = 唯一一组可调参数（核心框四边）。预览与成片把同一组
    // 值送进同一个 resolveSafeArea，所以只有一个矩形、只有一套来源。
    coreMargins: body?.coreMargins,
  });
  // The preview endpoint re-resolves while the user types; only the generation
  // path writes the log, so nothing is spammed and nothing is swallowed either.
  if (silent) return resolution;
  safeAreaModule
    .describeSafeArea(resolution)
    .forEach((line) =>
      line.startsWith("警告：")
        ? console.warn(`[safe-area] ${line}`)
        : console.log(`[safe-area] ${line}`),
    );
  return resolution;
};

/**
 * 取景基准没有独立入口（2026-11-07 合并）：`mapRect` 恒等于四分区的
 * `coreRect`。四分区的四条边界就是唯一一组可调参数 `body.coreMargins`
 * （上 / 下 / 左 / 右 = 核心框四条边距屏幕四边的像素），由
 * `resolveSafeAreaFor` 透传给 `resolveSafeArea` 一次派生。
 *
 * 历史上这里先后有两套覆盖参数：地图取景预览里的四个相对位移滑块、发布设置
 * 里的四边间距输入框，叠加出一个比核心区大一圈的取景矩形，预览里因此出现
 * 「文字边界」与「地图形状边界」两个框。那两条链路都已删除。现在只剩一组
 * 绝对边界值：`/api/framing/preview` 与 `/api/generate` 都经过本函数，
 * 预览响应也原样回传这份 safeArea，页面只画核心区那一个框。
 */

/**
 * 读数排版标尺（默认三行），与渲染端同源（`src/video/layout/labelPlacement.ts`）。
 * 预览页只拿这份数字，不自己写字号——网页与成片因此不会出现「字号/行距不一样」。
 */
const labelStyle = (rawScale) => {
  const p = labelPlacementModule;
  // 读数字号倍率：整套标尺等比放大后下发，预览回退路径（老接口没有 lines）
  // 与动态行口径一致。默认 1 时逐值不变。
  const m = p?.scaledLabelMetrics ? p.scaledLabelMetrics(rawScale) : null;
  return {
    font: m ? m.font : {rank: 18, name: 27, value: 20},
    baseline: m ? m.baseline : {rank: 26, name: 57, value: 84},
    box: m ? m.box : {width: 230, height: 92},
    // 4 分运镜全图预览的额外缩放走 scaledLabelStyle(style, factor) 的 scale，
    // 这里恒为 1。倍率已经体现在 font / baseline / box 和每条 lines[].size 上，
    // 绝不能塞进 scale，否则 labels 会被二次缩放。
    scale: 1,
    labelScale: m ? m.scale : 1,
    // 读数专用深蓝 #123B67（2026-12-01 起与标题同色系），不跟随 theme.text。
    ink: themeModule?.theme?.readoutInk ?? "#123B67",
    halo: p ? p.LABEL_HALO.color : "#FFFFFF",
    haloWidth: p ? p.LABEL_HALO.width : 6,
    // 拖拽上限：预览页用它判断「拖飞了」并弹回原位，与渲染端同一个数。
    maxOffset: p ? p.MAX_MANUAL_OFFSET_PX : 150,
  };
};

/**
 * 排名读数的真实落位：与 `ThailandMap` 调同一个 `placeLabel`，按**名次顺序**
 * 依次避让（诊断本身就是名次顺序），再叠上手动微调（预览图拖拽）。结果同时
 * 喂给安全区审计和网页预览，所以「拖过界回原位」这条规则在网页与 MP4 里一致。
 *
 * 返回每个府的矩形，预览直接照着画；审计只取矩形与冲突。
 */
const placeRankingLabels = (viewport, labelOffsets) => {
  if (!labelPlacementModule || !viewport) return [];
  const toRect = (bbox) => ({
    x0: bbox[0][0],
    y0: bbox[0][1],
    x1: bbox[1][0],
    y1: bbox[1][1],
  });
  const offsets = labelPlacementModule.normalizeLabelOffsetMap(labelOffsets);
  const occupied = [];
  return (viewport.diagnostics ?? []).map((diagnostic) => {
    const key = String(diagnostic.provinceId ?? "").trim().toUpperCase();
    const auto = labelPlacementModule.placeLabel({
      bounds: toRect(diagnostic.bboxPx),
      panelBounds: viewport.labelRect,
      keepOut: viewport.keepOutRect ?? null,
      occupied,
      // 显示列会改变行序列；`box` 与 `anchorY` 都由同一份
      // `resolveLabelLayout` 附在 viewport 上（锚点 = 名字行/数值行视觉中心），
      // 预览、审计、成片因此不会分叉，目标行始终压在府中心。
      // 缺省（三行）时两者回落共享常量，逐帧不变。
      box: viewport.labelBox ?? undefined,
      anchorY: viewport.labelAnchorY ?? undefined,
      // 落位参考矩形固定 1×：字号倍率只放大文字，不参与边界收进 / 避让，
      // 否则倍率一大读数会被推离府中心。占位也用同一份参考矩形。
      hitBox: viewport.labelHitBox ?? undefined,
      hitAnchorY: viewport.labelHitAnchorY ?? undefined,
    });
    // 避让只认**自动落位**的骨架：先把自动矩形放进 occupied，再叠手动位移。
    // 否则拖动一个读数会改变邻居的占位、把别人的位置一起带跑 —— 手动微调
    // 只该动被拖的那一个；拖出来的重叠由审计如实报出。
    occupied.push(auto.hitRect);
    const placement = labelPlacementModule.applyLabelOffset(auto, offsets[key]);
    return {diagnostic, placement, auto};
  });
};

/* -------------------------------------------------------------------------- *
 * 智能府级标签（两阶段，2026-12-09）
 *
 * 开关默认关闭：字段缺席 / 非布尔一律回落旧落位，成片逐帧不变。
 * 打开时预览只算 target + country 两个视口（网页要画的那张全图），
 * 生成算全部稳定视口（整体 target / 4 分运镜 country + 4 个分区）。
 * 同一个视口在两条路径上用同样的算法与输入，结果逐字节一致。
 * -------------------------------------------------------------------------- */
const SMART_PREVIEW_VIEWPORTS = ["target", "country"];

const resolveSmartLabels = ({
  body,
  safeArea,
  displayColumns,
  hideFinaleValues,
  labelLayout,
  viewportKeys,
}) => {
  const enabled = smartLabelLayoutModule
    ? smartLabelLayoutModule.normalizeSmartLabels(body.smartLabels)
    : body.smartLabels === true;
  if (
    !enabled ||
    !framingModule ||
    !labelPlacementModule ||
    !provinceGeoJson ||
    !safeArea ||
    !labelLayout
  ) {
    return { enabled: false, layout: null };
  }
  try {
    const layout = computeSmartLayout({
      framingModule,
      quadCameraModule,
      geo: provinceGeoJson,
      body,
      safeArea,
      labelLayout,
      displayColumns,
      hideFinaleValues,
      buildLabelText: labelPlacementModule.buildLabelText,
      viewportKeys,
    });
    return { enabled: true, layout };
  } catch (error) {
    // 几何库 / 字体文件异常时不能让整条生成流程挂掉：如实报错并回落旧落位。
    console.warn(
      `[smart-labels] 布局计算失败，回落旧落位：${error.message}`,
    );
    return { enabled: false, layout: null, error: error.message };
  }
};

/**
 * 预览页要画的内容：落位矩形 + 按显示列决定的若干行文字。
 * 文字口径与 `ThailandMap` 一致：`valueLabel` 优先，否则用千分位；单位来自项目。
 *
 * `rect` 是**自动落位**的矩形，`offset` 是叠加在上面的手动位移 —— 网页拖动时
 * 直接用 transform 平移，不再等一次服务端往返；重新打开页面时读同一个 offset。
 */
const rankingLabelsPayload = (
  viewport,
  rankings,
  unit,
  labelOffsets,
  columns,
  labelScale,
  // 4 分运镜全图编辑视图会把前端文字行按 countryLabelScale 缩小，但落位矩形
  // 是设计画布坐标。把矩形整体下移 (1 − drawScale) × anchorY，才能让缩小后的
  // 目标行中心仍压在府中心（否则倍率越大、全图读数越往上飘）。主预览为 1。
  drawScale = 1,
) => {
  const byId = new Map(
    (Array.isArray(rankings) ? rankings : []).map((row) => [
      String(row?.provinceId ?? "").trim().toUpperCase(),
      row,
    ]),
  );
  // 显示列决定要画几行、每行基线/字号、块高，以及按实际显示行取值的对齐锚点。
  // 默认三列时这份 layout 与历史三行完全一致；勾了英文名则多一行、块也
  // 跟着变高，锚点始终指向名字（或数值）行中心，压在府中心。
  const layout = labelPlacementModule
    ? labelPlacementModule.resolveLabelLayout(columns, labelScale)
    : null;
  const layoutViewport = layout
    ? {
        ...viewport,
        labelBox: layout.box,
        labelAnchorY: layout.anchorY,
        labelHitBox: layout.hitBox,
        labelHitAnchorY: layout.hitAnchorY,
      }
    : viewport;
  const drawShiftY = (1 - drawScale) * (layout?.anchorY ?? 0);
  return placeRankingLabels(layoutViewport, labelOffsets)
    .map(({diagnostic, placement, auto}) => {
      const row = byId.get(String(diagnostic.provinceId).trim().toUpperCase());
      if (!row) return null;
      const valueText =
        row.valueLabel ??
        (Number.isFinite(Number(row.value))
          ? formatRankingValue(row.value)
          : String(row.value ?? ""));
      // 单位：网页表格里每行自己填的 `unit` 优先，没这个字段才回退到项目级
      // `unit`（兼容旧 API 调用）；留空则只有数值。直接跟在数值后面，成片
      // `ThailandMap` 用同一口径拼，预览与 MP4 一字不差。
      const unitText = String(row.unit ?? unit ?? "").trim();
      // 每行文本走共享纯函数：数值 / 单位两个开关独立生效，取消的列不占空行。
      const lineText = labelPlacementModule
        ? labelPlacementModule.buildLabelText({ ...row, unit: unitText }, columns, "")
        : {
            // 与共享模块 formatRankLabel 同口径：去掉 NO 前缀，只留两位编号。
            rank: String(row.rank).padStart(2, "0"),
            provinceEn: String(row.provinceEn ?? ""),
            provinceTh: String(row.provinceTh ?? ""),
            value: `${valueText}${unitText ? ` ${unitText}` : ""}`.trim(),
          };
      return {
        provinceId: diagnostic.provinceId,
        rank: row.rank,
        text: {
          // 旧三行字段保留给审计/外部 API；预览与成片实际照 `lines` 画。
          rank: lineText.rank,
          name: row.provinceTh || row.provinceEn || "",
          value: lineText.value,
          // 动态行：`dy` / `size` 来自共享标尺，4 分运镜全图视图整体缩放。
          // 空文本的行根本不下发（= 取消勾选就不显示、不占空行）。
          lines: (layout?.lines ?? [
            {key: "rank", baseline: 26, fontSize: 18},
            {key: "provinceTh", baseline: 57, fontSize: 27},
            {key: "value", baseline: 84, fontSize: 20},
          ])
            .map((line) => ({
              value: lineText[line.key] ?? "",
              dy: line.baseline,
              size: line.fontSize,
              spacing: line.key === "rank" ? 2 : 0,
            }))
            .filter((line) => line.value),
        },
        rect: drawShiftY
          ? {
              ...auto.panelRect,
              y0: auto.panelRect.y0 + drawShiftY,
              y1: auto.panelRect.y1 + drawShiftY,
            }
          : auto.panelRect,
        offset: placement.manualOffset ?? null,
        conflict: placement.conflict,
      };
    })
    .filter(Boolean);
};

/**
 * Audits where every floating rank label would land, plus the fixed headline
 * blocks, against the resolved safe area.
 *
 * Label positions are derived from `viewport.diagnostics` (the real projected
 * centre of every ranked province in the final viewport) and from the very same
 * `placeLabel` the map component calls — so this is a check of the *actual*
 * layout, not of a second guess. Nothing is silently hidden: every conflict is
 * reported with the element id, its component, the direction and the pixels.
 */
const auditSafeArea = (
  resolution,
  viewport,
  { silent = false, labelOffsets, titleLayout } = {},
) => {
  if (!safeAreaModule || !viewport || !resolution) return null;
  const elements = [];

  // Every revealed province keeps its readout on screen, so the audit mirrors the
  // render's placement order. Both sides use **rank order** (diagnostics already
  // come in ranking order, the map sorts by rank): the narration counts down
  // 5 → 1, so reveal order would describe a layout the render never has.
  for (const {diagnostic, placement} of placeRankingLabels(viewport, labelOffsets)) {
    elements.push({
      id: `label:${diagnostic.provinceId}`,
      component: "ThailandMap/placeLabel",
      // 用与字号倍率无关的落位参考矩形：放大字号是用户主动选择的视觉外扩，
      // 不该让安全区审计随之冒出越界告警。1× 时它与 panelRect 完全相同，
      // 手动拖拽的偏移同样已叠上（applyLabelOffset 会一起平移 hitRect）。
      rect: placement.hitRect,
      // `panel`, not `text`: every revealed province keeps its readout on screen
      // now, so two readouts really can collide in the render — the pairwise
      // overlap check must see them instead of skipping them.
      kind: "panel",
      // Manual drags are part of the layout under audit: if a hand-placed block
      // collides with the rail or a neighbour, that is exactly what the user
      // just did, and the audit should say so instead of checking the auto layout.
      ...(placement.manualOffset ? { manualOffset: placement.manualOffset } : {}),
      conflict: placement.conflict,
    });
  }

  // The fixed headline blocks: their rects mirror the styles the render applies.
  // 2026-12-01：标题改为「头/核心/次级」三行 + 40% 白条带 + 下方三行附言，
  // 行序列与高度来自共享 titleLayout.ts。条带中心仍落在核心框上 1/3 处
  // （titleCenterY），整组从「条带顶」排到「附言底」，高度 totalHeight。
  // 审计按核心区口径取 x（条带实际通栏 1080px，见 titleLayout.ts），纵向用
  // 真实高度；没有 titleLayout 时退回历史的 110px 近似，旧调用不受影响。
  // The footer sits just inside the core rect's bottom edge.
  const titleCenterY =
    resolution.coreRect.y0 +
    (resolution.coreRect.y1 - resolution.coreRect.y0) / 3;
  const titleTopY = titleLayout
    ? titleCenterY - (titleLayout.bandHeight || 0) / 2
    : titleCenterY - 55;
  const titleBottomY = titleLayout
    ? titleTopY + titleLayout.totalHeight
    : titleCenterY + 55;
  elements.push(
    {
      id: "header:title",
      component: "ThailandRankingVideo/header",
      kind: "text",
      rect: {
        x0: resolution.coreRect.x0,
        y0: titleTopY,
        x1: resolution.coreRect.x1,
        y1: titleBottomY,
      },
    },
    {
      id: "footer:meta",
      component: "ThailandRankingVideo/footer",
      kind: "text",
      rect: {
        x0: resolution.coreRect.x0,
        y0: resolution.coreRect.y1 - 48,
        x1: resolution.coreRect.x1,
        y1: resolution.coreRect.y1 - 24,
      },
    },
  );

  const audit = safeAreaModule.auditSafeAreaLayout({
    resolution,
    elements,
    labelGapPx: resolution.contentGapPx,
  });

  const labelConflicts = elements.filter((element) => element.conflict);
  // Only real violations (outside the safe area, or inside the action rail)
  // fail the check. Two labels overlapping is reported separately: the video
  // shows one label at a time, so a potential overlap between neighbouring
  // provinces is a hint, not a defect.
  const ok = audit.issues.length === 0;

  if (!silent) {
    labelConflicts.forEach((element) =>
      console.warn(`[safe-area] ${element.conflict.detail}`),
    );
    audit.lines.forEach((line) => console.warn(`[safe-area] ${line}`));
    if (ok) {
      console.log(
        `[safe-area] 布局检查通过：${elements.length} 个元素均在安全区内（右 ${resolution.margins.right}px / 下 ${resolution.margins.bottom}px 已避开）` +
          (audit.overlaps.length
            ? `；另有 ${audit.overlaps.length} 处潜在标签重叠（成片同一时刻只显示一个标签，属提示）`
            : ""),
      );
    }
  }

  return {
    ok,
    platform: audit.platform,
    descriptionTier: audit.descriptionTier,
    issues: audit.issues,
    overlaps: audit.overlaps,
    violatingIds: audit.violatingIds,
    labelConflicts: labelConflicts.map((element) => element.conflict),
    checkedElements: elements.length,
  };
};

/** Compact safe-area summary for the timeline file and the HTTP response. */
const safeAreaSummary = (resolution) =>
  resolution
    ? {
        version: resolution.version,
        provenance: resolution.provenance,
        verified: resolution.verified,
        platform: resolution.platform,
        platformLabel: resolution.platformLabel,
        descriptionTier: resolution.descriptionTier,
        descriptionChars: resolution.descriptionChars,
        margins: resolution.margins,
        bottomSource: resolution.bottomSource,
        contentGapPx: resolution.contentGapPx,
        coreRect: resolution.coreRect,
        labelRect: resolution.labelRect,
        interactiveRect: resolution.interactiveRect,
        interactiveGapRect: resolution.interactiveGapRect,
        mapRect: resolution.mapRect,
        warnings: resolution.warnings,
      }
    : null;

const framingSummary = (viewport) =>
  viewport
    ? {
        mode: viewport.mode,
        requestedMode: viewport.requestedMode,
        preset: viewport.preset,
        coverageThreshold: viewport.coverageThreshold,
        allowOutlierDrop: viewport.allowOutlierDrop,
        coverage: viewport.coverage,
        coveredCount: viewport.coveredCount,
        totalCount: viewport.totalCount,
        center: viewport.center,
        zoom: viewport.zoom,
        referenceZoom: viewport.referenceZoom,
        cameraMove: viewport.cameraMove,
        contextFloor: viewport.contextFloor,
        contextFloorApplied: viewport.contextFloorApplied,
        countryLonSpan: viewport.countryLonSpan,
        visibleLonSpan: viewport.visibleLonSpan,
        keptIds: viewport.keptIds,
        droppedIds: viewport.droppedIds,
        missingIds: viewport.missingIds,
        warnings: viewport.warnings,
      }
    : null;

const wavDuration = (file) => {
  const buffer = fs.readFileSync(file);
  const byteRate = buffer.readUInt32LE(28);
  const dataTag = buffer.indexOf(Buffer.from("data"));
  if (dataTag < 0 || !byteRate) throw new Error("Request failed");
  return buffer.readUInt32LE(dataTag + 4) / byteRate;
};

const insertAudioGaps = async ({
  input,
  output,
  duration,
  gaps,
  items,
  run,
  remotionCli,
}) => {
  // `gaps[i]` is the silence that follows item i — normally the inter-line gap,
  // but the item before the closing line carries the finale pause plus the
  // whole-ranking hold. A video with no silence at all stays untouched.
  const silenced = Array.isArray(gaps) && gaps.some((value) => value > 0);
  if (!silenced || items.length < 2) return input;

  const totalCharacters =
    items.reduce((sum, item) => sum + item.text.length, 0) || 1;

  const spokenDurations = items.map(
    (item) => (duration * item.text.length) / totalCharacters,
  );

  const filters = [];
  const concatInputs = [];
  let cursor = 0;

  spokenDurations.forEach((segmentDuration, index) => {
    const audioLabel = `a${index}`;

    filters.push(
      `[0:a]atrim=start=${cursor}:end=${cursor + segmentDuration},` +
        `asetpts=PTS-STARTPTS[${audioLabel}]`,
    );
    concatInputs.push(`[${audioLabel}]`);

    cursor += segmentDuration;

    const silence = Number(gaps[index]) || 0;
    if (index < spokenDurations.length - 1 && silence > 0) {
      const silenceLabel = `s${index}`;

      filters.push(`anullsrc=r=24000:cl=mono:d=${silence}[${silenceLabel}]`);
      concatInputs.push(`[${silenceLabel}]`);
    }
  });

  const filterComplex =
    `${filters.join(";")};` +
    `${concatInputs.join("")}concat=n=${concatInputs.length}:v=0:a=1[out]`;

  await run(process.execPath, [
    remotionCli,
    "ffmpeg",
    "-y",
    "-i",
    input,
    "-filter_complex",
    filterComplex,
    "-map",
    "[out]",
    "-ar",
    "24000",
    "-ac",
    "1",
    "-c:a",
    "pcm_s16le",
    output,
  ]);

  return output;
};

/**
 * 逐行音频拼接：每行已单独合成，边界就是真实句子边界，只需在行间插静音。
 *
 * 旧的 insertAudioGaps 用 atrim 按字符比例去切一整段合成音频，而真实语速与
 * 字符数并不成正比，句子会被拦腰截断、误差逐行累积。逐行拼接从根上消掉
 * 这个漂移：时间轴用的每行时长，就是这里拼进去的那段音频的长度。
 */
const joinLineAudio = async ({ inputs, gaps, output, run, remotionCli }) => {
  const filters = [];
  const concatInputs = [];
  inputs.forEach((_input, index) => {
    const audioLabel = `a${index}`;
    filters.push(
      `[${index}:a]aresample=24000,aformat=channel_layouts=mono[${audioLabel}]`,
    );
    concatInputs.push(`[${audioLabel}]`);
    const silence = Number(gaps[index]) || 0;
    if (index < inputs.length - 1 && silence > 0) {
      const silenceLabel = `s${index}`;
      filters.push(
        `anullsrc=r=24000:cl=mono:d=${silence}[${silenceLabel}]`,
      );
      concatInputs.push(`[${silenceLabel}]`);
    }
  });
  const filterComplex =
    `${filters.join(";")};` +
    `${concatInputs.join("")}concat=n=${concatInputs.length}:v=0:a=1[out]`;
  await run(process.execPath, [
    remotionCli,
    "ffmpeg",
    "-y",
    ...inputs.flatMap((input) => ["-i", input]),
    "-filter_complex",
    filterComplex,
    "-map",
    "[out]",
    "-ar",
    "24000",
    "-ac",
    "1",
    "-c:a",
    "pcm_s16le",
    output,
  ]);
  return output;
};

const muxAudioIntoVideo = async ({ videoInput, audioInput, output, muxDuration }) => {
  await run(process.execPath, [
    remotionCli,
    "ffmpeg",
    "-y",
    "-i",
    videoInput,
    "-i",
    audioInput,
    "-map",
    "0:v:0",
    "-map",
    "1:a:0",
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    // The video runs `finalHoldSeconds` past the narration so the last province
    // stays visible; pad the audio to exactly the video length. A bare `apad`
    // pads forever and deadlocks `-shortest` (the muxer then never finalises
    // the mp4), so the pad gets an explicit whole duration instead.
    "-af",
    `apad=whole_dur=${muxDuration}`,
    output,
  ]);
};
const readBody = (req) =>
  new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 2_000_000) {
        reject(new Error("Request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(body || "{}"));
      } catch {
        reject(new Error("Invalid JSON request"));
      }
    });
    req.on("error", reject);
  });

const server = http.createServer(async (req, res) => {
  const pathname = decodeURIComponent(
    new URL(req.url ?? "/", "http://localhost").pathname,
  );

  if (req.method === "GET" && pathname === "/api/tts/speakers") {
    try {
      const output = await runPowerShell(
        path.join(root, "scripts", "tts-speakers.ps1"),
      );
      // ConvertTo-Json emits a bare object when only one voice is installed.
      const parsed = output ? JSON.parse(output) : [];
      const voices = Array.isArray(parsed) ? parsed : [parsed];
      json(res, 200, { engine: "sapi", voices });
    } catch (error) {
      json(res, 500, { error: error.message });
    }
    return;
  }

  if (req.method === "GET" && pathname === "/api/tts/engines") {
    try {
      json(res, 200, await ttsRegistry.describe());
    } catch (error) {
      json(res, 500, { error: error.message });
    }
    return;
  }

  const modelsMatch = pathname.match(/^\/api\/tts\/engines\/([^/]+)\/models$/);
  if (req.method === "GET" && modelsMatch) {
    const engine = ttsRegistry.get(modelsMatch[1]);
    if (!engine)
      return json(res, 404, {
        error: { code: "UNKNOWN_ENGINE", message: "Unknown TTS engine" },
      });
    return json(res, 200, engine.descriptor.models);
  }

  const capabilitiesMatch = pathname.match(
    /^\/api\/tts\/models\/([^/]+)\/capabilities$/,
  );
  if (req.method === "GET" && capabilitiesMatch) {
    const model = ttsRegistry.getModel(capabilitiesMatch[1]);
    if (!model)
      return json(res, 404, {
        error: { code: "UNKNOWN_MODEL", message: "Unknown TTS model" },
      });
    return json(res, 200, model.capabilities);
  }

  const modelVoicesMatch = pathname.match(
    /^\/api\/tts\/models\/([^/]+)\/voices$/,
  );
  if (req.method === "GET" && modelVoicesMatch) {
    try {
      const modelId = modelVoicesMatch[1];
      const descriptor = ttsRegistry
        .listDescriptors()
        .find((item) => item.models.some((model) => model.id === modelId));
      const engine = descriptor && ttsRegistry.get(descriptor.id);
      if (!engine)
        throw Object.assign(new Error("Unknown TTS model"), {
          statusCode: 404,
          code: "UNKNOWN_MODEL",
        });
      const language =
        new URL(req.url, "http://localhost").searchParams.get("language") ||
        "auto";
      json(res, 200, await engine.listVoices(modelId, language));
    } catch (error) {
      jsonError(res, error);
    }
    return;
  }

  const voicesMatch = pathname.match(/^\/api\/tts\/engines\/([^/]+)\/voices$/);
  if (req.method === "GET" && voicesMatch) {
    try {
      const engine = ttsRegistry.get(voicesMatch[1]);
      if (!engine) throw new Error("Request failed");
      const language =
        new URL(req.url, "http://localhost").searchParams.get("language") ||
        "auto";
      json(
        res,
        200,
        await engine.listVoices(engine.descriptor.defaultModel, language),
      );
    } catch (error) {
      json(res, 500, { error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/provinces/resolve") {
    try {
      if (!provinceAuditModule || !provinceGeoJson) {
        throw Object.assign(
          new Error(
            "当前 Node 无法直接执行 TypeScript，府名解析不可用；可直接填府 ID",
          ),
          { statusCode: 501, code: "PROVINCE_LOOKUP_UNAVAILABLE" },
        );
      }
      const body = await readBody(req);
      // The form fills 府 ID / 英文名 / 泰文名 from whichever column the user
      // touched; the fuzzy half of that lives here so the browser does not
      // re-implement (and drift from) the normalisation rules.
      json(
        res,
        200,
        provinceAuditModule.lookupProvince(provinceGeoJson, body.value),
      );
    } catch (error) {
      jsonError(res, error);
    }
    return;
  }

  /**
   * 解析请求里的 4 分运镜配置。默认框是 quadCamera 里固化的 4 个 stage
   * 坐标（用户实调并生成视频的那组），预览与生成走完全相同的算法与同一份
   * safeArea / framing 参数。
   */
  const resolveQuadCamera = (body, safeArea, existingIntro) => {
    if (!framingModule || !quadCameraModule || !provinceGeoJson) return null;
    const stage = framingModule.MAP_STAGE;
    const framingStage = safeArea
      ? {
          mapRect: safeArea.mapRect,
          labelRect: safeArea.labelRect,
          keepOutRect: safeArea.interactiveGapRect,
        }
      : undefined;
    const introViewport =
      existingIntro ??
      framingModule.resolveViewport(
        provinceGeoJson,
        (Array.isArray(body.rankings) ? body.rankings : []).map(
          (row) => row?.provinceId,
        ),
        {...(body.framing ?? {}), fitMode: "full-country"},
        stage,
        framingStage,
      );
    const ratio = quadCameraModule.parseZoneRatio(
      body.zoneRatio ?? quadCameraModule.DEFAULT_ZONE_RATIO,
    );
    const defaults = quadCameraModule.defaultZoneRects(
      introViewport,
      provinceGeoJson,
      ratio,
    );
    const config = quadCameraModule.normalizeQuadCamera(body, defaults, stage);
    return {...config, introViewport, stage};
  };

  if (req.method === "POST" && pathname === "/api/framing/preview") {
    try {
      if (!framingModule || !provinceGeoJson) {
        throw Object.assign(
          new Error(
            "当前 Node 无法直接执行 TypeScript，取景预览不可用；生成流程不受影响",
          ),
          { statusCode: 501, code: "FRAMING_UNAVAILABLE" },
        );
      }
      const body = await readBody(req);
      const { options } = framingModule.normalizeFramingOptions(body.framing);
      // 取景矩形由四分区直接派生（mapRect === coreRect）：这份 safeArea 既
      // 参与取景计算，也原样回给前端 —— 面板读数与遮罩都用它。
      const safeArea = resolveSafeAreaFor(body, { silent: true });
      const viewport = framingModule.resolveViewport(
        provinceGeoJson,
        (Array.isArray(body.rankings) ? body.rankings : []).map(
          (row) => row?.provinceId,
        ),
        // Raw options on purpose: `resolveViewport` validates them and merges the
        // validation warnings into `viewport.warnings`, so nothing is swallowed.
        body.framing,
        framingModule.MAP_STAGE,
        safeArea
          ? {
              mapRect: safeArea.mapRect,
              labelRect: safeArea.labelRect,
              keepOutRect: safeArea.interactiveGapRect,
            }
          : undefined,
      );
      // 显示列：网页工具条的四个复选框。服务端再规整一次（缺省/非法值回落
      // 默认），并把按列算出的文字块附给取景结果，让安全区审计与读数落位
      // 看到的是同一份高度 —— 勾了英文名多一行时不会互相分叉。
      const displayColumns = labelPlacementModule
        ? labelPlacementModule.normalizeDisplayColumns(body.displayColumns)
        : null;
      // 读数字号倍率：与网页工具条同源，整套标尺等比放大后同时交给落位、
      // 安全区审计、预览读数与成片渲染，四者不会分叉。
      const labelScale = labelPlacementModule
        ? labelPlacementModule.normalizeLabelScale(body.labelScale)
        : 1;
      // 片尾整体图「不显示数值」：与网页复选框同源规整（只认真布尔，
      // 缺省 false = 片尾照常显示数值，逐帧不变）。预览端只把规整值回显
      // 到取景信息提示、仍画完整读数；生成端把它写进 render props，
      // 由 ThailandMap 在片尾隐去数值 / 单位行。
      const hideFinaleValues = labelPlacementModule
        ? labelPlacementModule.normalizeHideFinaleValues(body.hideFinaleValues)
        : false;
      const labelLayout = labelPlacementModule
        ? labelPlacementModule.resolveLabelLayout(displayColumns, labelScale)
        : null;
      // 智能府级标签（两阶段）：开关关闭时 enabled=false、layout=null，
      // 下面的响应 / render props 不会多出任何字段，成片逐帧不变。
      const smartLabels = resolveSmartLabels({
        body,
        safeArea,
        displayColumns,
        hideFinaleValues,
        labelLayout,
        viewportKeys: SMART_PREVIEW_VIEWPORTS,
      });
      const labelViewport = labelLayout
        ? {
            ...viewport,
            labelBox: labelLayout.box,
            labelAnchorY: labelLayout.anchorY,
            labelHitBox: labelLayout.hitBox,
            labelHitAnchorY: labelLayout.hitAnchorY,
          }
        : viewport;
      // 标题三行 + 附言三行：网页工具条直送，服务端用共享排版模块算出逐行
      // 字号 / 颜色 / 条带高度，预览照着画，与成片、安全区审计同一份数值。
      const titleLayout = titleLayoutModule
        ? titleLayoutModule.resolveTitleLayout({
            titleLines: body.titleLines,
            titleSubColor: body.titleSubColor,
            bandOpacity: body.bandOpacity,
            postscript: body.postscript,
            postscriptGap: body.postscriptGap,
            postscriptOffsetX: body.postscriptOffsetX,
            titleFontSizes: body.titleFontSizes,
            postscriptFontSizes: body.postscriptFontSizes,
            // 片头「单位」：预览 / 成片 / 时间轴回查同一组输入，规整后写进
            // titleLayout.unitOverlay（留空为 null，预览与成片都不画）。
            unitOverlay: body.unitOverlay,
            unitOverlayFontSize: body.unitOverlayFontSize,
            unitOverlayOffsetX: body.unitOverlayOffsetX,
            unitOverlayOffsetY: body.unitOverlayOffsetY,
            // 换行下拉：'wrap' 时共享模块切多行、仍右对齐；缺省 'nowrap'。
            unitOverlayWrap: body.unitOverlayWrap,
            title: body.title,
            subtitle: body.subtitle,
          })
        : null;
      const labelAudit = auditSafeArea(safeArea, labelViewport, {
        silent: true,
        labelOffsets: body.labelOffsets,
        titleLayout,
      });
      // Opening position of the intro camera move: the whole country, resolved
      // with the same options the render uses (only `fitMode` is overridden), so
      // the preview can show both ends of the move instead of guessing.
      const introViewport = framingModule.resolveViewport(
        provinceGeoJson,
        (Array.isArray(body.rankings) ? body.rankings : []).map(
          (row) => row?.provinceId,
        ),
        { ...(body.framing ?? {}), fitMode: "full-country" },
        framingModule.MAP_STAGE,
        safeArea
          ? {
              mapRect: safeArea.mapRect,
              labelRect: safeArea.labelRect,
              keepOutRect: safeArea.interactiveGapRect,
            }
          : undefined,
      );
      // 4 分运镜：默认框、规整后的 4 个框、以及整张全图的投影路径。
      // 预览在 quad 模式下用 countryPaths 画底图，框就画在这套坐标里。
      // 这里刻意仍传**未缩放**的 introViewport：4 个分区框、countryPaths、
      // countryLabels 的坐标语义不能随「全图溢出值」漂移。
      const quad = resolveQuadCamera(body, safeArea, introViewport);
      // 「全图溢出值」只派生一份开场 / 片尾用的全图视口，供前端展示调整后的
      // zoom 与溢出范围。基准 introViewport 保持原样。
      const countryOverflow = framingModule.normalizeCountryOverflow(
        body.framing?.countryOverflow,
      );
      const countryViewport = framingModule.applyCountryOverflow(
        introViewport,
        countryOverflow,
      );
      // Path data is produced by the same projection the render uses, so what
      // the browser draws is pixel-for-pixel what Remotion will draw.
      json(res, 200, {
        options,
        viewport,
        introViewport: framingSummary(introViewport),
        countryViewport: framingSummary(countryViewport),
        countryOverflow,
        countryOverflowBox:
          quad && quad.cameraMode === "quad" && countryViewport !== introViewport
            ? framingModule.projectBounds(countryViewport, provinceGeoJson)
            : undefined,
        paths: framingModule.projectFeatures(viewport, provinceGeoJson),
        countryPaths:
          quad && quad.cameraMode === "quad"
            ? framingModule.projectFeatures(introViewport, provinceGeoJson)
            : undefined,
        quad: quad
          ? {
              cameraMode: quad.cameraMode,
              zoneRatio: quad.zoneRatio,
              zoneRects: quad.zoneRects,
              ratioValid: quad.ratio !== null,
              labels: quadCameraModule.QUAD_ZONE_LABELS,
            }
          : null,
        safeArea,
        labelAudit,
        // 排名读数：网页预览按这份矩形 + 文案把若干行字画在府上，字号/基线也来自
        // 服务端（`labelStyle`），所以预览看到的就是成片的版面。手动拖拽的偏移
        // 原样回传（`labelOffsets`），刷新页面后读数还停在拖过的位置。
        labels: rankingLabelsPayload(
          viewport,
          body.rankings,
          body.unit,
          body.labelOffsets,
          displayColumns,
          labelScale,
        ),
        // 4 分运镜的编辑视图画的是「整张全图」，上面的 `labels` 是按推近取景
        // 排的，直接画会跑到画面外。这里按开场全图投影重新落位一份，让四分区
        // 预览也能看到每个排名府的编号 / 府名 / 数值（成片读数仍用 `labels`）。
        countryLabels:
          quad && quad.cameraMode === "quad"
            ? rankingLabelsPayload(
                introViewport,
                body.rankings,
                body.unit,
                body.labelOffsets,
                displayColumns,
                labelScale,
                // 全图视图前端把文字行缩到 0.6，落位矩形同步按这个倍数修正。
                0.6,
              )
            : undefined,
        // 全图下府很小，读数整体缩小这个倍数，避免十来个标签糊成一团。
        countryLabelScale: 0.6,
        labelOffsets: labelPlacementModule
          ? labelPlacementModule.normalizeLabelOffsetMap(body.labelOffsets)
          : {},
        labelStyle: labelStyle(labelScale),
        // 回显服务端实际生效的显示列，方便核对预览用的行序列。
        displayColumns: displayColumns ?? undefined,
        // 片尾整体图「不显示数值」的规整值：前端取景信息据此加提示行。
        // 预览 SVG 的 labels / countryLabels 仍是完整读数，不受它裁剪。
        hideFinaleValues,
        // 回显实际生效的读数字号倍率（1 = 原始，2 = 放大一倍）。
        labelScale,
        // 智能府级标签：开关关闭时这两个字段完全缺席，前端与成片都不变。
        // 打开时回显服务端算好的两阶段布局（各视口矩形 + 经纬度锚点），
        // 预览叠加与生成写进 render props 的是同一份计算结果。
        ...(smartLabels.enabled
          ? { smartLabels: true, smartLabelLayout: smartLabels.layout }
          : {}),
        // 标题三行 + 40% 白条带 + 附言三行的完整版面：预览照这份画，
        // 与成片 / 安全区审计同一份数值（见 titleLayout.ts）。
        titleLayout,
        // 预览画条带 / 附言要用的常量（配色、留白、间距），同样来自共享模块。
        titlePreview: titleLayoutModule
          ? {
              // 条带透明度：用规整后实际生效的 bandColor / bandOpacity，而不是
              // 写死的常量 —— 网页改了框，预览和成片才会一起变。缺省 0.4 时
              // 与旧的 TITLE_COLORS.band 是同一个字符串，逐像素不变。
              band:
                titleLayout?.bandColor ?? titleLayoutModule.TITLE_COLORS.band,
              bandOpacity:
                titleLayout?.bandOpacity ??
                titleLayoutModule.TITLE_BAND_OPACITY,
              postscriptHalo: titleLayoutModule.TITLE_COLORS.postscriptHalo,
              sidePadding: titleLayoutModule.TITLE_SIDE_PADDING,
              postscriptSidePadding:
                titleLayoutModule.POSTSCRIPT_SIDE_PADDING,
              // 用户框里填的实际间距（已由 resolveTitleLayout 规整），不是写死的
              // 默认常量：预览的附言位置才会和成片、安全区审计完全一致。
              postscriptGap: titleLayout.postscriptGap,
              // 附言整体平移（px，已规整）：预览把右对齐锚点加上它，正数右移。
              postscriptOffsetX: titleLayout.postscriptOffsetX,
              // 条带上下内边距：预览第一行从「条带顶 + padding」起画，和渲染端
              // flex 垂直居中一致（三行整体在条带里居中，两侧留白相等）。
              bandPaddingY: titleLayoutModule.TITLE_BAND_PADDING_Y,
              canvasWidth: titleLayoutModule.TITLE_CANVAS_WIDTH,
            }
          : null,
        // The full province list (id + 英文名 + 泰文名) feeds the 府 ID picker and
        // the name columns in the UI, so none of the three is ever typed from
        // memory, and choosing any one of them fills the other two.
        provinces:
          provinceAuditModule && provinceGeoJson
            ? provinceAuditModule.listProvinces(provinceGeoJson)
            : [],
        // Silent here on purpose: the preview runs while typing, the generation
        // path is the one that writes the log.
        audit:
          provinceAuditModule && provinceGeoJson
            ? provinceAuditModule.auditRankings(provinceGeoJson, body.rankings)
            : null,
      });
    } catch (error) {
      jsonError(res, error);
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/generate") {
    try {
      const body = await readBody(req);
      // 旁白文案必须与视频的「倒数揭晓」顺序一致：服务端按位置把文案行贴到
      // 降序 items 上，而网页表格是升序，手写 / 粘贴的升序文案会让语音名次
      // 与画面府名整体镜像错位（念「第 1 名 Bangkok」时点亮的是最后一名）。
      // 在 TTS 合成前按府名 / 名次把名次行重排成倒数顺序；识别不出来时
      // 保持原文案不动，绝不猜。
      const opening = String(body.opening || "").trim();
      // 结束语：可留空。留空时整条链路（items / 静音 / 时间轴 / 时长）与
      // 没有这个功能之前完全一致，成片逐帧不变。
      const closing = String(body.closing || "").trim();
      const ranked = (Array.isArray(body.rankings) ? body.rankings : [])
        .slice()
        .sort((a, b) => Number(b.rank) - Number(a.rank));
      const scriptOrder = narrationModule
        ? narrationModule.reorderScriptLines(body.script, ranked, opening, closing)
        : null;
      if (scriptOrder?.text) body.script = scriptOrder.text;
      const ttsRequest = normalizeTtsRequest(body);
      if (!ttsRequest.text) throw new Error("TTS text cannot be empty");

      // 每行要念的文本必须在合成之前就定下来：旧逻辑把整段 TTS 音频按「字符数
      // 比例」切给每一行，而真实语速并不与字符数成正比（开场白实测念了 16.6s，
      // 按字符只分到 13.44s），于是句子被拦腰截断、误差逐行累积，画面点亮的府
      // 与语音念的府越来越错位。现在逐行合成，用每行音频的真实时长驱动时间轴。
      // 脚本文案与排名表逐行对齐，行序就是视频的倒数揭晓顺序。
      const scriptLines = narrationModule
        ? narrationModule.alignScriptLines(
            body.script,
            (opening ? 1 : 0) + ranked.length + (closing ? 1 : 0),
          )
        : null;
      const lineAt = (index) => (scriptLines ? scriptLines[index] : undefined);
      const lineOffset = opening ? 1 : 0;
      // One item is one gap-delimited block of audio. A ranking item carries the
      // two `parts` it is spoken in, and each part becomes its own timeline
      // segment below, so the map can light the province as its name is voiced
      // instead of waiting for the whole line to be read out.
      const items = [
        ...(opening ? [{ type: "opening", text: lineAt(0) || opening }] : []),
        ...ranked.map((ranking, index) => {
          const narration = narrationModule
            ? narrationModule.buildRankingNarration(
                ranking,
                lineAt(lineOffset + index),
              )
            : null;
          // 与网页 narration() / narration.ts 的 buildRankingLine 同源：只念
          // 泰文府名，不附括号英文名（否则泰语 TTS 会把同音的英文名再念一遍）。
          const parts = narration?.parts ?? [
            { part: "rank", text: `Rank ${ranking.rank}: ` },
            {
              part: "name",
              text: `${ranking.provinceTh || ranking.provinceEn}, ${formatRankingValue(ranking.value)}`,
            },
          ];
          return {
            type: "ranking",
            rank: ranking.rank,
            provinceId: ranking.provinceId,
            provinceEn: ranking.provinceEn,
            provinceTh: ranking.provinceTh,
            parts,
            text: narration?.text ?? parts.map((part) => part.text).join(""),
          };
        }),
        // 结束语排在最后一段，但它和最后一句排名之间不是普通停顿：那段静音是
        // 「空一拍 + 片尾全部展示」，等完整榜单真的亮出来之后，结束语才开口。
        ...(closing
          ? [
              {
                type: "closing",
                text: lineAt(lineOffset + ranked.length) || closing,
              },
            ]
          : []),
      ];
      // 行内 rank / name 两段仍按字符比例切分该行的真实音频，误差被关在一行
      // 之内，不再跨行累积。
      const totalCharacters =
        items.reduce((sum, item) => sum + item.text.length, 0) || 1;
      if (!Array.isArray(body.rankings) || !body.rankings.length)
        throw new Error("Request failed");

      // The id/name check runs first: a row that points at province A while
      // naming province B would otherwise render a perfectly valid — and
      // completely wrong — highlight.
      const provinceAudit = auditProvinces(body.rankings);
      if (
        body.strictNaming === true &&
        provinceAudit &&
        provinceAudit.mismatched.length
      ) {
        throw Object.assign(
          new Error(
            `provinceId 与名称不一致，已按 strictNaming 拒绝生成：${provinceAudit.mismatched
              .map(
                (item) =>
                  `${item.provinceId}=${item.geoName}（填的是 ${item.givenName}${
                    item.suggestedIds.length
                      ? `，应为 ${item.suggestedIds.join('/')}`
                      : ''
                  }）`,
              )
              .join("；")}`,
          ),
          { statusCode: 400, code: "PROVINCE_NAME_MISMATCH" },
        );
      }

      // The platform safe area is resolved first: it depends on the publish
      // description (a request field), not on anything the render computes, and
      // it feeds the static viewport below.
      // 与 /api/framing/preview 用同一个派生函数：取景矩形就是核心区，
      // MP4 与预览构图完全一致，没有可漂移的独立参数。
      const safeArea = resolveSafeAreaFor(body);

      // The static viewport is resolved once, from the complete ranking set and
      // before any render work starts, then held for the whole video. Resolving
      // it here also writes the framing log (including every region that ends up
      // outside the frame).
      const viewport = resolveFraming(body.rankings, body.framing, safeArea);
      // 显示列与预览同源：规整后的四列写进 render props，文字块高度同时
      // 交给安全区审计，成片与预览的落位不会分叉。
      const displayColumns = labelPlacementModule
        ? labelPlacementModule.normalizeDisplayColumns(body.displayColumns)
        : null;
      // 读数字号倍率：与网页工具条同源，整套标尺等比放大后同时交给落位、
      // 安全区审计、预览读数与成片渲染，四者不会分叉。
      const labelScale = labelPlacementModule
        ? labelPlacementModule.normalizeLabelScale(body.labelScale)
        : 1;
      // 片尾整体图「不显示数值」：与网页复选框同源规整（只认真布尔，
      // 缺省 false = 片尾照常显示数值，逐帧不变）。预览端只把规整值回显
      // 到取景信息提示、仍画完整读数；生成端把它写进 render props，
      // 由 ThailandMap 在片尾隐去数值 / 单位行。
      const hideFinaleValues = labelPlacementModule
        ? labelPlacementModule.normalizeHideFinaleValues(body.hideFinaleValues)
        : false;
      const labelLayout = labelPlacementModule
        ? labelPlacementModule.resolveLabelLayout(displayColumns, labelScale)
        : null;
      // 智能府级标签（两阶段）：开关关闭时 enabled=false、layout=null，
      // 下面的响应 / render props 不会多出任何字段，成片逐帧不变。
      const smartLabels = resolveSmartLabels({
        body,
        safeArea,
        displayColumns,
        hideFinaleValues,
        labelLayout,
        // 生成端要写进 render props 的是全部稳定视口（整体 target / 4 分运镜
        // country + 4 个分区），预览只算它要画的那两张，同一视口结果一致。
        viewportKeys: null,
      });
      const labelViewport = labelLayout
        ? {
            ...viewport,
            labelBox: labelLayout.box,
            labelAnchorY: labelLayout.anchorY,
            labelHitBox: labelLayout.hitBox,
            labelHitAnchorY: labelLayout.hitAnchorY,
          }
        : viewport;
      // 标题三行 + 附言三行：与预览同源，规整后写进 render props 与 timeline，
      // 同时把真实条带 / 附言高度交给安全区审计。
      const titleLayout = titleLayoutModule
        ? titleLayoutModule.resolveTitleLayout({
            titleLines: body.titleLines,
            titleSubColor: body.titleSubColor,
            bandOpacity: body.bandOpacity,
            postscript: body.postscript,
            postscriptGap: body.postscriptGap,
            postscriptOffsetX: body.postscriptOffsetX,
            titleFontSizes: body.titleFontSizes,
            postscriptFontSizes: body.postscriptFontSizes,
            // 片头「单位」：预览 / 成片 / 时间轴回查同一组输入，规整后写进
            // titleLayout.unitOverlay（留空为 null，预览与成片都不画）。
            unitOverlay: body.unitOverlay,
            unitOverlayFontSize: body.unitOverlayFontSize,
            unitOverlayOffsetX: body.unitOverlayOffsetX,
            unitOverlayOffsetY: body.unitOverlayOffsetY,
            // 换行下拉：'wrap' 时共享模块切多行、仍右对齐；缺省 'nowrap'。
            unitOverlayWrap: body.unitOverlayWrap,
            title: body.title,
            subtitle: body.subtitle,
          })
        : null;
      const safeAreaAudit = auditSafeArea(safeArea, labelViewport, {
        labelOffsets: body.labelOffsets,
        titleLayout,
      });
      // 4 分运镜：与 /api/framing/preview 完全同源的分区框与比例规整。
      const quad = resolveQuadCamera(body, safeArea);

      const outputName = safeName(body.outputName);
      const wavPath = path.join(generatedDir, `${outputName}.wav`);
      const timelinePath = path.join(
        generatedDir,
        `${outputName}.timeline.json`,
      );
      const mp4Path = path.join(generatedDir, `${outputName}.mp4`);
      const textPath = path.join(generatedDir, `${outputName}.txt`);
      fs.writeFileSync(textPath, ttsRequest.text, "utf8");

      const engineId = String(
        body.ttsEngine || ttsConfig.defaultEngine || "edge",
      );
      const descriptor = ttsRegistry.get(engineId)?.descriptor;
      const unifiedRequest = normalizeUnifiedTtsRequest(body, {
        engineId,
        modelId: descriptor?.defaultModel,
        voiceId: descriptor?.defaultVoice,
      });
      const { engine } = await validateTtsRequest(ttsRegistry, unifiedRequest);
      await engine.synthesize({
        ...ttsRequest,
        language: unifiedRequest.language,
        voice: unifiedRequest.voiceId,
        model: unifiedRequest.modelId,
        speed: unifiedRequest.controls.speed,
        format: unifiedRequest.output.format,
        parameters: unifiedRequest.parameters,
        textPath,
        output: wavPath,
      });

      // 逐行合成：每一行单独请求 TTS，边界天然精确，时间轴直接用每行音频的
      // 真实时长，不再用「字符数比例」猜。整段 wav 仍保留为下载用的纯人声版。
      const lineWavPaths = items.map((_, index) =>
        path.join(generatedDir, `${outputName}.line-${index}.wav`),
      );
      const lineTextPaths = items.map((_, index) =>
        path.join(generatedDir, `${outputName}.line-${index}.txt`),
      );
      let lineDurations = null;
      try {
        const wholeTextLength = ttsRequest.text.length || 1;
        for (let index = 0; index < items.length; index += 1) {
          const line = items[index].text;
          fs.writeFileSync(lineTextPaths[index], line, "utf8");
          await engine.synthesize({
            ...ttsRequest,
            text: line,
            // 逐行时段落数为 1；按该行字符占比缩放目标时长，让 edge / SAPI
            // 这类按目标时长调语速的引擎维持与整段合成相同的语速。
            targetSeconds:
              ttsRequest.targetSeconds *
              items.length *
              (line.length / wholeTextLength),
            language: unifiedRequest.language,
            voice: unifiedRequest.voiceId,
            model: unifiedRequest.modelId,
            speed: unifiedRequest.controls.speed,
            format: unifiedRequest.output.format,
            parameters: unifiedRequest.parameters,
            textPath: lineTextPaths[index],
            output: lineWavPaths[index],
          });
        }
        const measured = lineWavPaths.map(wavDuration);
        if (measured.some((value) => !Number.isFinite(value) || value <= 0)) {
          throw new Error("逐行音频时长无效");
        }
        lineDurations = measured;
      } catch (error) {
        // 引擎不支持 / 网络失败时退回旧的整段音频 + 字符比例切分，保证生成
        // 流程不比改动前更容易失败；时间轴日志会记下实际采用的模式。
        console.warn(
          `[tts] 逐行合成失败，回退按字符比例切分整段音频：${error.message}`,
        );
        lineDurations = null;
      }

      const sourceDuration = wavDuration(wavPath);
      // 成片音轨的「人声总长」：逐行成功时是每行真实时长之和，否则是整段 wav。
      const spokenDuration = lineDurations
        ? lineDurations.reduce((sum, value) => sum + value, 0)
        : Math.max(0, sourceDuration);
      const fps = Math.max(1, Number(body.fps) || 30);
      const gap = Math.max(0, Number(body.gap) || 0);
      const { width, height } = parseResolution(body.resolution);
      const duration = spokenDuration;
      // The readouts now show one at a time and only the closing beat presents
      // the complete ranking, so that final shot needs real reading time. The
      // page value wins; leave it empty and it scales with the province count
      // (5 → 4.5s, capped at 8s).
      const finaleHold =
        Number.isFinite(Number(body.finaleHold)) && body.finaleHold !== undefined && body.finaleHold !== null && body.finaleHold !== ""
          ? Math.max(0, Number(body.finaleHold))
          : (timelineModule?.finaleHoldSeconds?.(ranked.length) ?? 1.5);
      // 有结束语时这段停留**就是**结束语前的静音，必须能被网页「片尾全部展示」
      // 独立调大调小：原来取 max(gap, finaleHold)，gap=2 时把值调到 2 以下
      // 完全没有反应。`gap` 只管各排名之间的解说节奏，不该反过来锁死片尾。
      // 无结束语时片尾是最后一幕，保留兜底，与旧版逐帧一致。
      const finalHoldSeconds = timelineModule?.resolveFinalHoldSeconds
        ? timelineModule.resolveFinalHoldSeconds(finaleHold, gap, Boolean(closing))
        : (closing ? finaleHold : Math.max(gap, finaleHold));
      // The closing shot is preceded by a silent beat (readouts leave → empty map
      // → whole ranking returns), which is added on top of the reading time so
      // the pause never shortens the hold. Same constant the timeline uses, so
      // the muxed audio and the composition report the same length.
      const finalePauseSeconds = timelineModule?.FINALE_PAUSE_SECONDS ?? 0.6;
      // 每段后面的静音长度。普通排名行之间是 `gap`；最后一句排名之后（也就是
      // 结束语之前）换成「空一拍 + 片尾全部展示」，让完整榜单先亮够，再念
      // 结束语。这段值同时进 segments、插静音的 ffmpeg 和 `audioSegments`，
      // 所以画面、音频、时间轴三处永远一致。没有结束语时全部退回 `gap`，
      // 与旧版逐帧相同。
      const closingGapSeconds = closing
        ? (timelineModule?.closingDelaySeconds?.(finalHoldSeconds) ??
          finalePauseSeconds + finalHoldSeconds)
        : 0;
      const gapAfterSeconds = items.map((item, index) => {
        if (index === items.length - 1) return 0;
        return items[index + 1].type === "closing" ? closingGapSeconds : gap;
      });
      // Each item keeps its share of the synthesized audio; inside an item the
      // parts split that share by their own text length. The silence only lands
      // on the last part, so it still separates provinces and never interrupts
      // a line (the audio itself is only sliced per item — see insertAudioGaps).
      let cursor = 0;
      const segments = [];
      items.forEach((item, index) => {
        // 逐行合成时用该行音频的真实时长；回退时才退回按字符比例估算。
        const spoken = lineDurations
          ? lineDurations[index]
          : (spokenDuration * item.text.length) / totalCharacters;
        const { parts, ...head } = item;
        const pieces = parts ?? [{ text: item.text }];
        const piecesCharacters =
          pieces.reduce((sum, piece) => sum + piece.text.length, 0) || 1;
        const gapAfter = gapAfterSeconds[index] ?? 0;
        let pieceCursor = cursor;

        pieces.forEach((piece, pieceIndex) => {
          const pieceDuration = (spoken * piece.text.length) / piecesCharacters;
          segments.push({
            ...head,
            ...(piece.part ? { part: piece.part } : {}),
            text: piece.text,
            start: +pieceCursor.toFixed(3),
            duration: +pieceDuration.toFixed(3),
            gapAfter: pieceIndex === pieces.length - 1 ? gapAfter : 0,
          });
          pieceCursor += pieceDuration;
        });

        cursor += spoken + gapAfter;
      });
      // 旁白音轨的真实长度（含句间静音、也含结束语前那段片尾静默）。
      const totalDuration = +cursor.toFixed(3);
      // 结束语念完后再留一点余韵，避免最后一句被切掉。没有结束语时仍是
      // 「空一拍 + 片尾停留」，与旧版一致。
      const closingHoldSeconds = closing
        ? (timelineModule?.CLOSING_HOLD_SECONDS ?? 1.5)
        : 0;
      const videoDuration = +(
        totalDuration +
        (closing ? closingHoldSeconds : finalePauseSeconds + finalHoldSeconds)
      ).toFixed(3);

      // The map lights a province when its *name* is voiced — the rank piece has
      // just been read out and the voice moves onto the province — so the
      // animation window opens at the start of the `name` piece. Everything else
      // (the opening line and the rank piece) only reveals at its own end, where
      // there is nothing to light.
      const revealAt = segments.map((segment) =>
        segment.part === "name"
          ? segment.start
          : segment.start + segment.duration,
      );
      segments.forEach((segment, index) => {
        const nextReveal =
          index + 1 < revealAt.length ? revealAt[index + 1] : videoDuration;
        segment.mapAnimationStart = +revealAt[index].toFixed(3);
        segment.mapAnimationDuration = +Math.max(
          0,
          nextReveal - revealAt[index],
        ).toFixed(3);
      });

      const totalFrames = Math.ceil(videoDuration * fps);

      // The title header is an intro card: it leaves the stage once the opening
      // line has been spoken (`0` when there is no opening line to wait for).
      const titleEnd =
        segments[0]?.type === "opening"
          ? +(segments[0].start + segments[0].duration).toFixed(3)
          : 0;

      // The intro camera move: it starts `CAMERA_START_DELAY_SECONDS` after the
      // video begins and lands the instant the *first* ranking line has read out
      // its rank ("อันดับ 5"), so the province name is spoken in front of a
      // standing camera. A rank piece has no highlight of its own, which is why
      // its end (`start + duration`, silence excluded) is the landing beat.
      // `CAMERA_END_SECONDS` (when set) pins the landing beat to an absolute time
      // instead. Recorded in the timeline so a rendered MP4 can be traced back to
      // its camera path.
      const cameraDelay = Math.max(0, CAMERA_START_DELAY_SECONDS);
      const firstRankSegment = segments.find(
        (segment) => segment.part === "rank",
      );
      const automaticLandSeconds = firstRankSegment
        ? firstRankSegment.start + firstRankSegment.duration
        : segments[0]?.type === "opening"
          ? segments[0].start + segments[0].duration
          : 0;
      const cameraLandSeconds =
        typeof CAMERA_END_SECONDS === "number" &&
        Number.isFinite(CAMERA_END_SECONDS)
          ? Math.max(CAMERA_END_SECONDS, cameraDelay + 1 / fps)
          : automaticLandSeconds;
      const cameraMove =
        viewport?.cameraMove !== false && cameraLandSeconds > 0
          ? {
              enabled: true,
              // Keep a beat of travel when the rank is announced faster than the
              // delay (mirrors `CAMERA_MIN_FRAMES` in the timeline module).
              start: +Math.min(
                cameraDelay,
                Math.max(0, cameraLandSeconds - 6 / fps),
              ).toFixed(3),
              end: +cameraLandSeconds.toFixed(3),
            }
          : { enabled: false, start: 0, end: 0 };

      const timeline = {
        title: body.title,
        // 标题三行 + 附言三行：回查这次成片实际用的文案与次级颜色。
        titleLines: titleLayoutModule
          ? titleLayoutModule.normalizeTitleLines(
              body.titleLines,
              body.title,
              body.subtitle,
            )
          : undefined,
        titleSubColor: titleLayout?.subColor ?? undefined,
        // 条带不透明度：回查这次成片实际生效的值（缺省 0.4）。
        bandOpacity: titleLayout?.bandOpacity ?? undefined,
        postscript: titleLayoutModule
          ? titleLayoutModule.normalizePostscript(body.postscript)
          : undefined,
        // 附言与标题的间距（px）：回查这次成片实际生效的值。
        postscriptGap: titleLayout?.postscriptGap ?? undefined,
        // 附言整体水平平移（px）：回查这次成片实际生效的值（可负）。
        postscriptOffsetX: titleLayout?.postscriptOffsetX ?? undefined,
        // 六行各自的字体大小（px）：回查这次成片实际用的字号设置。
        titleFontSizes: titleLayoutModule
          ? titleLayoutModule.normalizeTitleFontSizes(body.titleFontSizes)
          : undefined,
        postscriptFontSizes: titleLayoutModule
          ? titleLayoutModule.normalizePostscriptFontSizes(body.postscriptFontSizes)
          : undefined,
        // 片头「单位」：回查这次成片实际用的文案 / 字号 / 两个平移值。
        // 留空时 normalizeUnitOverlayText 得空串，成片与没有这一栏时一致。
        unitOverlay: titleLayoutModule
          ? titleLayoutModule.normalizeUnitOverlayText(body.unitOverlay)
          : undefined,
        unitOverlayFontSize: titleLayoutModule
          ? titleLayoutModule.normalizeUnitOverlayFontSize(body.unitOverlayFontSize)
          : undefined,
        unitOverlayOffsetX: titleLayoutModule
          ? titleLayoutModule.normalizeUnitOverlayOffsetX(body.unitOverlayOffsetX)
          : undefined,
        unitOverlayOffsetY: titleLayoutModule
          ? titleLayoutModule.normalizeUnitOverlayOffsetY(body.unitOverlayOffsetY)
          : undefined,
        // 换行下拉：回查这次成片实际生效的 nowrap / wrap。
        unitOverlayWrap: titleLayoutModule
          ? titleLayoutModule.normalizeUnitOverlayWrap(body.unitOverlayWrap)
          : undefined,
        outputName,
        fps,
        width,
        height,
        resolution: `${width}x${height}`,
        // 旁白文案原本是升序、已在合成前重排为倒数揭晓顺序时记 true，
        // 方便在时间轴文件里回查「语音名次与画面府名是否同序」。
        scriptReordered: scriptOrder?.reordered === true,
        // 显示列：回查这次成片读数实际画了哪几行（默认 = 泰文名/数值/单位）。
        displayColumns: displayColumns ?? null,
        // 片尾整体图「不显示数值」：回查这次成片是否隐藏了片尾数值 / 单位。
        hideFinaleValues,
        // 读数字号倍率：回查这次成片实际用的放大倍数（1 = 原始大小）。
        labelScale,
        // 智能府级标签：回查这次成片是否启用了两阶段 Polylabel 布局。
        smartLabels: smartLabels.enabled,
        // 语音时序来源：per-line = 每行音频真实时长（精确）；estimated = 整段
        // 合成后按字符比例切分（回退，可能逐行累积偏差）。回查「念的和亮的是否
        // 同序同时」时先看这里，再对照 segments 的 start / mapAnimationStart。
        speechTiming: {
          mode: lineDurations ? "per-line" : "estimated",
          lineDurations: lineDurations
            ? lineDurations.map((value) => +value.toFixed(3))
            : null,
        },
        ttsEngine: engineId,
        language: ttsRequest.language,
        voice: ttsRequest.voice,
        speed: ttsRequest.speed,
        format: ttsRequest.format,
        speaker: ttsRequest.voice,
        targetSpeechDuration: ttsRequest.targetSeconds,
        ttsModel: ttsRequest.model,
        gap,
        // 结束语（留空时不写这一块）：原文 + 它在成片里开口的时刻，方便回查
        // 「这句话落在第几秒」。
        ...(closing
          ? {
              closing: {
                text: closing,
                start:
                  segments.find((segment) => segment.type === "closing")
                    ?.start ?? null,
                holdSeconds: closingHoldSeconds,
              },
            }
          : {}),
        // Seconds of narrated audio (gaps and the pre-closing silence included);
        // the rendered video is a little longer so the closing shot — or the
        // sign-off — is never cut mid-word.
        audioDuration: totalDuration,
        finalHoldSeconds,
        totalDuration: videoDuration,
        totalFrames,
        titleEnd,
        cameraMove,
        ...(quad && quad.cameraMode === "quad"
          ? {
              quad: {
                cameraMode: "quad",
                zoneRatio: quad.zoneRatio,
                zoneRects: quad.zoneRects,
              },
            }
          : {}),
        framing: viewport
          ? {
              // Raw options plus the values that actually took effect: without
              // `allowOutlierDrop`, a stale `coverageThreshold: 0.9` is clamped
              // to 1, and the audit file must not suggest otherwise.
              options: {
                ...(body.framing ?? {}),
                coverageThreshold: viewport.coverageThreshold,
                allowOutlierDrop: viewport.allowOutlierDrop,
              },
              viewport: framingSummary(viewport),
            }
          : undefined,
        provinceAudit: provinceAudit ?? undefined,
        // Platform UI safe area used for this render: margins, tiers, the four
        // rectangles and every compatibility warning, so a timeline file alone is
        // enough to reproduce (and audit) the layout.
        safeArea: safeAreaSummary(safeArea) ?? undefined,
        safeAreaAudit: safeAreaAudit ?? undefined,
        // 手动微调记录：哪个府的读数被拖到哪里，时间轴文件里可追溯。
        labelOffsets: labelPlacementModule
          ? labelPlacementModule.normalizeLabelOffsetMap(body.labelOffsets)
          : undefined,
        segments,
      };
      fs.writeFileSync(timelinePath, JSON.stringify(timeline, null, 2), "utf8");

      const gappedWavPath = path.join(generatedDir, `${outputName}.gapped.wav`);

      if (lineDurations) {
        await joinLineAudio({
          inputs: lineWavPaths,
          gaps: gapAfterSeconds,
          output: gappedWavPath,
          run,
          remotionCli,
        });
      } else {
        // 回退：整段音频按字符比例切分（改动前的行为），至少不会生成失败。
        const audioSource = await insertAudioGaps({
          input: wavPath,
          output: gappedWavPath,
          duration,
          gaps: gapAfterSeconds,
          items,
          run,
          remotionCli,
        });
        // 完全无静音时旧函数直接返回原文件；保证下游 mux 总能拿到音轨。
        if (audioSource !== gappedWavPath) {
          fs.copyFileSync(audioSource, gappedWavPath);
        }
      }
      // 逐行合成的中间文件只在生成期间有用，成片音轨已拼好。
      for (const temporary of [...lineWavPaths, ...lineTextPaths]) {
        fs.rmSync(temporary, { force: true });
      }
      // 拼出来的音轨长度应与人声 + 行间静音完全一致；偏差过大说明音频与
      // 时间轴脱节，记录下来便于排查「语音与亮起错位」。
      const gappedDuration = wavDuration(gappedWavPath);
      if (Math.abs(gappedDuration - totalDuration) > 0.15) {
        console.warn(
          `[tts] 音轨时长 ${gappedDuration.toFixed(3)}s 与时间轴 ${totalDuration.toFixed(3)}s 不一致`,
        );
      }

      const renderPropsPath = path.join(
        generatedDir,
        `${outputName}.props.json`,
      );

      const renderProps = {
        project: {
          title: String(body.title || ""),
          subtitle: "",
          // 标题三行 + 附言三行：与预览同一份输入，渲染端 resolveTitleLayout
          // 规整；空行不占位，三行全空则不画条带。次级颜色由颜色框决定。
          titleLines: titleLayoutModule
            ? titleLayoutModule.normalizeTitleLines(
                body.titleLines,
                body.title,
                body.subtitle,
              )
            : undefined,
          titleSubColor: titleLayout?.subColor ?? undefined,
          // 条带不透明度：渲染端 resolveTitleLayout 按它拼 bandColor（缺省 0.4）。
          bandOpacity: titleLayout?.bandOpacity ?? undefined,
          postscript: titleLayoutModule
            ? titleLayoutModule.normalizePostscript(body.postscript)
            : undefined,
          // 附言与标题的间距（px）：渲染端 resolveTitleLayout 按它排附言。
          postscriptGap: titleLayout?.postscriptGap ?? undefined,
          // 附言整体水平平移（px）：渲染端按它把右对齐附言块整体位移。
          postscriptOffsetX: titleLayout?.postscriptOffsetX ?? undefined,
          // 六行各自的字体大小（px）：渲染端 resolveTitleLayout 按它定每行字号，
          // 超长内容仍自动缩字，绝不超屏。
          titleFontSizes: titleLayoutModule
            ? titleLayoutModule.normalizeTitleFontSizes(body.titleFontSizes)
            : undefined,
          postscriptFontSizes: titleLayoutModule
            ? titleLayoutModule.normalizePostscriptFontSizes(body.postscriptFontSizes)
            : undefined,
          // 片头「单位」：与预览同一份输入，渲染端 resolveTitleLayout 规整成
          // unitOverlay；留空 → 空串 → 不画，成片逐帧不变。
          unitOverlay: titleLayoutModule
            ? titleLayoutModule.normalizeUnitOverlayText(body.unitOverlay)
            : undefined,
          unitOverlayFontSize: titleLayoutModule
            ? titleLayoutModule.normalizeUnitOverlayFontSize(body.unitOverlayFontSize)
            : undefined,
          unitOverlayOffsetX: titleLayoutModule
            ? titleLayoutModule.normalizeUnitOverlayOffsetX(body.unitOverlayOffsetX)
            : undefined,
          unitOverlayOffsetY: titleLayoutModule
            ? titleLayoutModule.normalizeUnitOverlayOffsetY(body.unitOverlayOffsetY)
            : undefined,
          // 换行下拉：渲染端 resolveTitleLayout 按它切行 / 统一右对齐锚点。
          unitOverlayWrap: titleLayoutModule
            ? titleLayoutModule.normalizeUnitOverlayWrap(body.unitOverlayWrap)
            : undefined,
          // 读数字号倍率：渲染端 resolveLabelLayout 按它把整套标尺等比放大。
          labelScale,
          // 项目级单位只作兜底：网页表格里每行自定义的单位在 rankings 里，
          // 由 ThailandMap 优先取用。外部 API 只传顶层 unit 时仍然生效。
          unit: String(body.unit ?? ""),
          // 显示列：与预览请求同一份勾选状态，渲染端按它决定读数画哪几行。
          ...(displayColumns ? { displayColumns } : {}),
          // 智能府级标签（两阶段）：只在开关打开时写这两个字段。关闭 /
          // 字段缺席时 render props 与改动前逐字节一致，成片逐帧不变；
          // 打开时布局是服务端算好的静态数据，渲染端只读不算（确定性）。
          ...(smartLabels.enabled
            ? { smartLabels: true, smartLabelLayout: smartLabels.layout }
            : {}),
          // 片尾整体图「不显示数值」：与预览同源的规整布尔值。渲染端
          // ThailandMap 只在片尾（frame >= finaleAt）隐去数值 / 单位行，
          // 逐个解说段与开场逐帧不变；缺省 false 时成片完全不变。
          hideFinaleValues,
          locale: "th",
          rankings: body.rankings,
          // The opening line is narrated, so it lives in audioSegments rather
          // than being a silent intro card.
          introDuration: 0,
          // Keeps the last province on screen after its reveal instead of
          // cutting the video the instant its narration ends.
          finalHoldDuration: finalHoldSeconds,
          audioSrc: "",
          fps,
          width,
          height,
          // Drives the video timeline from the real audio segments. Without
          // this the render fell back to the default 3.2s per province and
          // ffmpeg -shortest silently truncated the narration.
          audioSegments: segments.map((segment) => ({
            type: segment.type,
            ...(segment.type === "ranking" ? { rank: segment.rank } : {}),
            ...(segment.part ? { part: segment.part } : {}),
            duration: segment.duration,
            gapAfter: segment.gapAfter,
          })),
          // Same raw options as everywhere else: the framing module inside the
          // bundle validates them exactly like the server just did, so preview
          // and MP4 resolve to the identical viewport.
          framing: body.framing ?? {},
          // 4 分运镜：预览里拖好的 4 个分区框原样进成片，渲染端用同一份
          // 开场全图投影把它们换算成分区视口。整体模式不带这三个字段，
          // 成片与本次改动前逐帧一致。
          ...(quad && quad.cameraMode === "quad"
            ? {
                cameraMode: "quad",
                zoneRatio: quad.zoneRatio,
                zoneRects: quad.zoneRects,
              }
            : {}),
          // The resolved safe area travels with the props: the render consumes
          // these exact rectangles instead of re-deriving them, so the MP4 can
          // never disagree with the preview.
          platform: safeArea?.platform ?? undefined,
          safeArea: safeArea ?? undefined,
          // 预览图里手动拖拽过的读数位移，随生成请求一起进渲染 props：
          // `ThailandMap` 用同一个 `applyLabelOffset` 叠在自动落位上，所以 MP4
          // 与预览逐像素一致；超出上限的偏移在规整时就被丢弃（= 回自动落位）。
          labelOffsets: labelPlacementModule
            ? labelPlacementModule.normalizeLabelOffsetMap(body.labelOffsets)
            : undefined,
          // NOTE: `debugSafeArea` is deliberately **not** set here. The
          // development overlay only draws when the props explicitly ask for it,
          // so an exported MP4 can never contain the safe-area mask or labels.
        },
      };

      fs.writeFileSync(
        renderPropsPath,
        JSON.stringify(renderProps, null, 2),
        "utf8",
      );

      const sourceMp4 = path.join(generatedDir, `${outputName}.video.mp4`);

      await run(process.execPath, [
        remotionCli,
        "render",
        path.join(root, "src", "index.ts"),
        "ThailandProvinceRanking",
        sourceMp4,
        `--props=${renderPropsPath}`,
        `--fps=${fps}`,
        `--width=${width}`,
        `--height=${height}`,
      ]);

      await muxAudioIntoVideo({
        videoInput: sourceMp4,
        audioInput: gappedWavPath,
        output: mp4Path,
        // Exact length of the rendered video (totalFrames frames), so the
        // padded audio ends together with the last frame.
        muxDuration: +(totalFrames / fps).toFixed(3),
      });

      json(res, 200, {
        duration,
        // The rendered video, including the final hold — this is what the UI
        // reports and what the download actually plays.
        totalDuration: videoDuration,
        totalFrames,
        resolution: `${width}x${height}`,
        fps,
        framing: framingSummary(viewport),
        safeArea: safeAreaSummary(safeArea),
        safeAreaAudit: safeAreaAudit,
        // 这次成片实际采用的手动微调（规整后），UI 用它提示「已生效 N 处」。
        labelOffsets: labelPlacementModule
          ? labelPlacementModule.normalizeLabelOffsetMap(body.labelOffsets)
          : {},
        // `mismatched` is the actionable part; the UI turns it into a per-row
        // hint plus a one-click fix.
        provinceAudit: provinceAudit
          ? {
              mismatched: provinceAudit.mismatched,
              unknownIds: provinceAudit.unknownIds,
              duplicateIds: provinceAudit.duplicateIds,
              warnings: provinceAudit.warnings,
            }
          : null,
        files: {
          wav: `/out/generated/${outputName}.wav`,
          timeline: `/out/generated/${outputName}.timeline.json`,
          mp4: `/out/generated/${outputName}.mp4`,
        },
        names: {
          wav: `${outputName}.wav`,
          timeline: `${outputName}.timeline.json`,
          mp4: `${outputName}.mp4`,
        },
      });
    } catch (error) {
      jsonError(res, error);
    }
    return;
  }

  const relative =
    pathname === "/"
      ? "public/index.html"
      : pathname.startsWith("/out/")
        ? pathname.slice(1)
        : `public${pathname}`;
  const file = path.resolve(root, relative);
  if (
    !file.startsWith(root) ||
    !fs.existsSync(file) ||
    fs.statSync(file).isDirectory()
  ) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  res.writeHead(200, {
    "Content-Type": mime[path.extname(file)] ?? "application/octet-stream",
    // 开发页禁缓存：页面/脚本改动后普通刷新立即生效，避免浏览器沿用
    // 旧版 index.html（旧请求体缺字段会导致新控件"改了没反应"）。
    "Cache-Control": "no-store",
  });
  fs.createReadStream(file).pipe(res);
});

const port = Number(process.env.PORT ?? 3001);
server.listen(port, () => console.log(`Web UI: http://localhost:${port}`));
