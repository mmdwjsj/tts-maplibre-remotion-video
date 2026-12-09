/**
 * 两阶段智能标签布局（服务端唯一入口）。
 *
 * /api/framing/preview 与 /api/generate 都调这里，输出同一份数据：
 *   - 每个「镜头稳定视口」各一份 solo（单府解说）与 finale（片尾全图）
 *   - 每个标签带屏幕矩形 + 经纬度锚点，渲染端逐帧投影、文字跟着地图走
 *   - 字号恒定，隐藏的行不进矩形，片尾隐藏数值时只剩两位编号
 *
 * 不写 Date.now / 随机数进输出，同一输入字节一致。
 */
import * as G from './geometry.mjs';
import * as E from './engine.mjs';
import {loadFont, measureLabel} from './ttf-metrics.mjs';

const DEFAULT_FONT_FILE = 'public/fonts/Kanit-Bold.ttf';
/** 与渲染端新引擎路径 <text> 上显式指定的字体一致。 */
export const SMART_FONT_FAMILY = 'Kanit';
export const SMART_FONT_WEIGHT = 700;

const geometryCache = new Map();
const resultCache = new Map();
const RESULT_CACHE_LIMIT = 12;
let fontCache = null;

const getFont = (fontFile) => {
  const file = fontFile ?? DEFAULT_FONT_FILE;
  if (!fontCache || fontCache.file !== file) {
    fontCache = {file, font: loadFont(file)};
  }
  return fontCache.font;
};

export const clearSmartLayoutCache = () => {
  geometryCache.clear();
  resultCache.clear();
  fontCache = null;
};

const fingerprint = (viewport) =>
  `${Number(viewport.scale).toFixed(4)}:${(viewport.translate ?? [])
    .map((n) => Number(n).toFixed(4)).join(',')}`;

/** 只投影「当次排名府」：包含检测只需要该府自己的多边形，不用 77 府全量。 */
const provinceGeometryFor = (geo, ids, viewport) => {
  const key = `${fingerprint(viewport)}:${[...ids].sort().join(',')}`;
  if (geometryCache.has(key)) return geometryCache.get(key);
  const features = geo.features.filter((f) =>
    ids.has(String(f.properties.provinceId).toUpperCase()),
  );
  const projection = viewport.__projection;
  const provinces = G.projectProvinces({features}, projection, 0.6);
  geometryCache.set(key, provinces);
  return provinces;
};

const rankText = (value) => String(value).padStart(2, '0');

/**
 * 组装一个标签的可见行 → 真实字形矩形。
 * 没勾选的列根本不进 lines，所以既不占宽也不占高。
 */
const measuredRect = (font, lines, rankLetterSpacing = 2) =>
  measureLabel(
    font,
    lines.map((line) => ({
      key: line.key,
      text: line.text,
      fontSize: line.fontSize,
      letterSpacing: line.key === 'rank' ? rankLetterSpacing : 0,
    })),
    {lineHeight: 1.2, padX: 6, padY: 4},
  );

/**
 * @param {object} args
 * @param {object} args.framingModule  resolveViewport.ts（Node 类型擦除后直接 import）
 * @param {object} args.quadCameraModule  quadCamera.ts
 * @param {object} args.geo  泰国 77 府 GeoJSON
 * @param {object} args.body 请求体（rankings / framing / cameraMode / zoneRects ...）
 * @param {object} args.safeArea resolveSafeArea() 结果
 * @param {object} args.labelLayout labelPlacement.resolveLabelLayout() 结果
 * @param {object} args.displayColumns 规整后的显示列
 * @param {boolean} args.hideFinaleValues 片尾是否隐藏数值
 * @param {Function} args.buildLabelText labelPlacement.buildLabelText
 */
const computeUncached = ({
  framingModule: F,
  quadCameraModule: Q,
  geo,
  body,
  safeArea,
  labelLayout,
  displayColumns,
  hideFinaleValues,
  buildLabelText,
  fontFile,
  config: rawConfig,
  viewportKeys,
}) => {
  const rankings = Array.isArray(body.rankings) ? body.rankings : [];
  const font = getFont(fontFile);
  const framing = body.framing ?? {};
  const stageOpts = {
    fitRect: safeArea.mapRect,
    mapRect: safeArea.mapRect,
    labelRect: safeArea.labelRect,
    keepOutRect: safeArea.interactiveGapRect ?? null,
  };
  const intro = F.resolveViewport(
    geo, [], {...framing, fitMode: 'full-country'}, F.MAP_STAGE, stageOpts,
  );
  // 与 /api/framing/preview 的 countryPaths 底图逐值一致（它传 rankings ids）。
  const previewIntro = F.resolveViewport(
    geo,
    rankings.map((r) => r.provinceId),
    {...framing, fitMode: 'full-country'},
    F.MAP_STAGE,
    {
      mapRect: safeArea.mapRect,
      labelRect: safeArea.labelRect,
      keepOutRect: safeArea.interactiveGapRect,
    },
  );
  const target = F.resolveViewport(
    geo, rankings.map((r) => r.provinceId), framing, F.MAP_STAGE, stageOpts,
  );
  const country = F.applyCountryOverflow(intro, framing.countryOverflow);

  const viewports = new Map();
  // 预览只算它实际要画 / 要展示统计的视口；生成算全部。同一视口在两条
  // 路径上用同样的算法与输入，结果逐字节一致（预览/成片同源）。
  const requestedKeys = Array.isArray(viewportKeys)
    ? new Set(viewportKeys)
    : null;
  const attach = (key, viewport) => {
    if (requestedKeys && !requestedKeys.has(key)) return;
    const withProjection = {...viewport, __projection: F.createProjection(viewport)};
    viewports.set(key, withProjection);
  };
  attach('target', target);
  if (body.cameraMode === 'quad' && Q) {
    attach('country', country);
    const ratio = Q.parseZoneRatio(body.zoneRatio ?? Q.DEFAULT_ZONE_RATIO);
    const defaults = Q.defaultZoneRects(intro, geo, ratio);
    const rects = Q.sanitizeZoneRects(body.zoneRects, ratio, defaults, F.MAP_STAGE);
    Q.QUAD_ZONE_IDS.forEach((zone, index) => {
      attach(zone, Q.zoneViewport(
        intro, rects[index], safeArea.coreRect ?? safeArea.mapRect,
      ));
    });
  } else {
    // 整体模式开场插值的两端：全图视口。片尾停在 target（既有镜头设计）。
    attach('country', country);
  }

  const ids = new Set(
    rankings.map((r) => String(r.provinceId ?? '').trim().toUpperCase()).filter(Boolean),
  );
  const keepOuts = safeArea.interactiveGapRect ? [safeArea.interactiveGapRect] : [];
  const config = {
    ...E.DEFAULT_CONFIG,
    bounds: safeArea.mapRect,
    keepOuts,
    ...(rawConfig ?? {}),
  };

  const layoutOf = (viewport, stage) => {
    const provinces = provinceGeometryFor(geo, ids, viewport);
    const byId = new Map(provinces.map((p) => [p.id, p]));
    const labels = rankings.map((row) => {
      const id = String(row.provinceId ?? '').trim().toUpperCase();
      const texts = buildLabelText(
        {...row, unit: row.unit ?? body.unit ?? ''},
        displayColumns,
        body.unit ?? '',
      );
      const allLines = labelLayout.lines
        .filter((line) => texts[line.key])
        .map((line) => ({
          key: line.key,
          text: texts[line.key],
          fontSize: line.fontSize,
        }));
      const visible = stage === 'finale' && hideFinaleValues
        ? allLines.filter((line) => line.key === 'rank')
        : allLines;
      const rect = measuredRect(font, visible);
      return {
        id,
        rank: row.rank,
        text: rankText(row.rank),
        rect: {...rect, lines: rect.lines.map((line, i) => ({...line, key: visible[i].key}))},
      };
    }).filter((label) => byId.has(label.id));
    // 阶段一：逐个解说，同一帧只有一个读数可见 —— 每个府独立找自己的
    // 最优位置，绝不把其它府的读数当障碍物来避让（那会把文字推离府）。
    // 阶段二：片尾全图，所有编号同屏 —— 联合避让，不允许重叠。
    let result;
    if (stage === 'solo') {
      const items = labels.map((label) =>
        E.buildLayout({
          provinces, labels: [label], config, avoidCollisions: false,
        }).items[0],
      );
      result = {
        items,
        stats: {
          count: items.length,
          inside: items.filter((i) => i.mode === 'inside').length,
          overflow: items.filter((i) => i.mode === 'overflow').length,
          needsManual: items.filter((i) => i.mode === 'manual').length,
          collisions: 0,
          maxShiftPx: +Math.max(0, ...items.map((i) => i.shiftPx)).toFixed(2),
          maxOutsideArea: +Math.max(0, ...items.map((i) => i.outsideArea)).toFixed(2),
          fontSizeSet: [...new Set(items.flatMap((i) => i.lines.map((l) => l.fontSize)))],
        },
      };
    } else {
      result = E.buildLayout({provinces, labels, config});
    }
    const projection = viewport.__projection;
    // 预览底图（4 分运镜全图编辑视图的 countryPaths）用的是服务端
    // introViewport：它把当次 rankings 的 ids 传进 resolveViewport，
    // 而渲染端的 framingIntro 传空数组 —— 两者 scale 差约 3%。
    // 成片视口必须与渲染端一致（intro 用空 ids），所以这里单独再算一份
    // 「只给预览叠加用」的投影，避免橙框和底图错位。生成路径不带这两个字段。
    const previewProjection = requestedKeys ? F.createProjection(previewIntro) : null;
    const items = result.items.map((item) => {
      const geoAnchor = projection.invert
        ? projection.invert([item.x, item.y])
        : null;
      const previewPoint =
        previewProjection && geoAnchor ? previewProjection(geoAnchor) : null;
      return {
        ...item,
        provinceId: item.id,
        geoAnchor,
        ...(previewPoint
          ? {
              previewX: +Number(previewPoint[0]).toFixed(2),
              previewY: +Number(previewPoint[1]).toFixed(2),
            }
          : {}),
      };
    });
    return {items, stats: result.stats};
  };

  const out = [];
  for (const [key, viewport] of viewports) {
    const solo = layoutOf(viewport, 'solo');
    const finale = layoutOf(viewport, 'finale');
    out.push({
      key,
      scale: viewport.scale,
      translate: viewport.translate,
      solo,
      finale,
    });
  }
  return {
    font: {family: SMART_FONT_FAMILY, weight: SMART_FONT_WEIGHT},
    config: {
      clearance: config.clearance,
      minGap: config.minGap,
      maxOverflowRatio: config.maxOverflowRatio,
      angles: config.angles,
    },
    viewports: out,
    stats: {
      viewports: out.length,
      rankings: rankings.length,
      solo: out[0]?.solo.stats ?? null,
      finale: out[0]?.finale.stats ?? null,
      hideFinaleValues: hideFinaleValues === true,
    },
  };
};

/**
 * 结果缓存：预览与生成（以及页面连续重拉预览）共用同一份计算结果。
 * 指纹只取会影响布局的输入，不含耗时 / 时间戳，所以同一输入字节一致。
 */
const cacheFingerprint = (args) => JSON.stringify([
  args.body?.rankings,
  args.body?.framing,
  args.body?.cameraMode,
  args.body?.zoneRatio,
  args.body?.zoneRects,
  args.body?.unit,
  args.displayColumns,
  args.hideFinaleValues,
  args.labelLayout?.lines,
  args.config,
  args.viewportKeys,
  args.safeArea?.mapRect,
  args.safeArea?.labelRect,
  args.safeArea?.interactiveGapRect,
  args.safeArea?.coreRect,
]);

export const computeSmartLayout = (args) => {
  const key = cacheFingerprint(args);
  if (resultCache.has(key)) return resultCache.get(key);
  const result = computeUncached(args);
  if (resultCache.size >= RESULT_CACHE_LIMIT) {
    resultCache.delete(resultCache.keys().next().value);
  }
  resultCache.set(key, result);
  return result;
};

/** 渲染端按当前帧视口挑选最接近的稳定视口（转场插值帧用最近的一份）。 */
export const pickViewport = (viewports, framing) => {
  if (!Array.isArray(viewports) || !viewports.length) return null;
  const scale = Number(framing?.scale) || 0;
  const tx = framing?.translate?.[0] ?? 0;
  const ty = framing?.translate?.[1] ?? 0;
  let best = viewports[0];
  let bestScore = Infinity;
  for (const viewport of viewports) {
    const vx = viewport.translate?.[0] ?? 0;
    const vy = viewport.translate?.[1] ?? 0;
    const score =
      Math.abs(scale - viewport.scale) * 1000 +
      Math.hypot(tx - vx, ty - vy);
    if (score < bestScore) {
      bestScore = score;
      best = viewport;
    }
  }
  return best;
};
