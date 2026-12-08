/**
 * TikTok / 抖音 UI 安全区测试。
 *
 * Run with: npm run test:safe-area
 *
 * 覆盖任务文档要求的 12 个场景：TikTok / 抖音 × short / medium / long 六种组合，
 * 标签贴最左、贴最右、压在底部安全区边缘、两个标签重叠，泰/中/英混合描述，以及
 * 空描述、超长描述与异常配置。另外覆盖安全区接入取景后的行为，以及"正式渲染
 * 不含调试遮罩"。
 *
 * 测试直接加载 `src/safearea/safeArea.ts`、`src/video/layout/labelPlacement.ts`
 * 和 `src/framing/resolveViewport.ts`（Node 类型擦除），并读**真实的**
 * `src/config/safe-area.config.json`，所以测的是运行中的那一份实现与配置。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {
  DEFAULT_SAFE_AREA_CONFIG,
  SAFE_AREA_CONFIG_VERSION,
  auditSafeAreaLayout,
  checkBounds,
  checkKeepOut,
  checkOverlap,
  describeSafeArea,
  isDebugOverlayEnabled,
  normalizeSafeAreaConfig,
  resolveSafeArea,
  selectDescriptionTier,
} from '../../src/safearea/safeArea.ts';
import {
  EDGE_MARGIN,
  LABEL_BASELINE,
  LABEL_BOX,
  LABEL_CENTRE_RATIO,
  LABEL_FONT_SIZE,
  LABEL_NAME_CENTER_Y,
  MAX_MANUAL_OFFSET_PX,
  DEFAULT_DISPLAY_COLUMNS,
  DEFAULT_LABEL_SCALE,
  LABEL_SCALE_MIN,
  LABEL_SCALE_MAX,
  applyLabelOffset,
  buildLabelText,
  formatRankLabel,
  VALUE_MAX_FRACTION_DIGITS,
  formatRankingValue,
  labelFitsBounds,
  normalizeDisplayColumns,
  normalizeLabelOffset,
  normalizeLabelOffsetMap,
  normalizeLabelScale,
  placeLabel,
  resolveLabelLayout,
  scaledLabelMetrics,
} from '../../src/video/layout/labelPlacement.ts';
import {theme} from '../../src/config/theme.ts';
import {
  MAP_OVERLAY_BANDS,
  MAP_SAFE_INSET,
  MAP_STAGE,
  resolveViewport,
} from '../../src/framing/resolveViewport.ts';
import {loadSafeAreaConfig} from './load-safe-area-config.mjs';
import {
  TITLE_CANVAS_WIDTH,
  TITLE_COLORS,
  TITLE_UNIFORM_FONT,
  TITLE_BASE_FONT,
  TITLE_FONT_WEIGHTS,
  TITLE_LINE_HEIGHT_RATIO,
  TITLE_SIDE_PADDING,
  TITLE_BAND_PADDING_Y,
  TITLE_MIN_FONT,
  FONT_SIZE_MIN,
  FONT_SIZE_MAX,
  POSTSCRIPT_BASE_FONT,
  POSTSCRIPT_GAP,
  POSTSCRIPT_GAP_MIN,
  POSTSCRIPT_GAP_MAX,
  POSTSCRIPT_OFFSET_X,
  POSTSCRIPT_OFFSET_X_MIN,
  POSTSCRIPT_OFFSET_X_MAX,
  normalizePostscriptGap,
  normalizePostscriptOffsetX,
  normalizeFontSize,
  normalizeTitleFontSizes,
  normalizePostscriptFontSizes,
  normalizeSubColor,
  normalizeTitleLines,
  normalizePostscript,
  TITLE_BAND_OPACITY,
  TITLE_BAND_OPACITY_MIN,
  TITLE_BAND_OPACITY_MAX,
  normalizeBandOpacity,
  bandColorFor,
  estimateTextEm,
  fitFontSize,
  resolveTitleLayout,
} from '../../src/video/layout/titleLayout.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const configPath = path.join(root, 'src', 'config', 'safe-area.config.json');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const geojson = JSON.parse(
  fs.readFileSync(path.join(root, 'src', 'data', 'thailand-provinces.geo.json'), 'utf8'),
);

const EAST = ['TH-10', 'TH-11', 'TH-13', 'TH-20', 'TH-21', 'TH-22', 'TH-23'];

/** 描述样例：字符数 -> 等级。TikTok 三档统一 150px，抖音仍按文案分档。 */
const TIER_CASES = [
  ['short', 20, {tiktok: 150, douyin: 480}],
  ['medium', 120, {tiktok: 150, douyin: 540}],
  ['long', 260, {tiktok: 150, douyin: 600}],
];

const PLATFORMS = ['tiktok', 'douyin'];

const overlaps = (a, b) =>
  Math.min(a.x1, b.x1) > Math.max(a.x0, b.x0) &&
  Math.min(a.y1, b.y1) > Math.max(a.y0, b.y0);

/** 一个府在投影后的包围盒：中心 + 尺寸（默认 160x140，接近真实府尺度）。 */
const provinceAt = (cx, cy, width = 160, height = 140) => ({
  x0: cx - width / 2,
  y0: cy - height / 2,
  x1: cx + width / 2,
  y1: cy + height / 2,
});

const labelInput = (resolution, bounds) => ({
  bounds,
  panelBounds: resolution.labelRect,
  keepOut: resolution.interactiveGapRect,
});

/* -------------------------------------------------------------------------- *
 * 场景 1-6：平台 × 描述等级
 * -------------------------------------------------------------------------- */

for (const platform of PLATFORMS) {
  for (const [tier, chars, bottomByPlatform] of TIER_CASES) {
    const bottom = bottomByPlatform[platform];
    test(`场景：${platform} + ${tier} 描述（${chars} 字符）→ 底部预留 ${bottom}px`, () => {
      const resolution = resolveSafeArea(config, {
        platform,
        description: 'x'.repeat(chars),
      });

      assert.equal(resolution.platform, platform);
      assert.equal(resolution.descriptionTier, tier);
      assert.equal(resolution.descriptionChars, chars);
      assert.equal(resolution.margins.bottom, bottom);
      // 核心安全区跟着底部预留收缩。
      assert.equal(resolution.coreRect.y1, resolution.canvas.height - bottom);
      assert.equal(resolution.coreRect.y0, resolution.margins.top);
      assert.equal(resolution.coreRect.x0, resolution.margins.left);
      // 右侧互动栏禁入区贴着画布右边缘时，核心安全区右边界要收到「禁入区左边界
      // - contentGapPx」，否则贴着安全区右边放下内容会正好落进那段间距里；
      // 禁入区不贴右边缘时才等于「画布宽度 - 右边距」。
      const keepOutHugsRight =
        resolution.interactiveRect !== null &&
        resolution.interactiveRect.x1 >= resolution.canvas.width;
      assert.equal(
        resolution.coreRect.x1,
        keepOutHugsRight
          ? resolution.interactiveRect.x0 - resolution.contentGapPx
          : resolution.canvas.width - resolution.margins.right,
      );
      // 不论走哪条分支，核心安全区都不能与禁入区（含 contentGapPx 间距）相交。
      if (resolution.interactiveGapRect) {
        assert.equal(
          overlaps(resolution.coreRect, resolution.interactiveGapRect),
          false,
          '核心安全区不应与禁入区（含间距）相交',
        );
      }
      // 标签区已并入核心区（2026-11-07 简化）：不再有单独的「内框 / 标签安全带」。
      assert.deepEqual(resolution.labelRect, resolution.coreRect);
      // 取景矩形已合并进核心区（2026-11-07）：地图与文字共用一条边界，
      // 页面不再出现第二个框。
      assert.deepEqual(resolution.mapRect, resolution.coreRect);
      // 参数来源标注清楚，且没有把估值当成官方规范。
      assert.equal(resolution.provenance, 'initial-estimate');
      assert.equal(resolution.version, config.version);
      assert.deepEqual(resolution.warnings, []);
    });
  }
}

test('场景：描述等级边界可配置，且 short/medium/long 使用各自的底部预留', () => {
  const tiers = normalizeSafeAreaConfig(config).config.tiers;
  assert.equal(selectDescriptionTier('', tiers).id, 'short');
  assert.equal(selectDescriptionTier('a'.repeat(80), tiers).id, 'short');
  assert.equal(selectDescriptionTier('a'.repeat(81), tiers).id, 'medium');
  assert.equal(selectDescriptionTier('a'.repeat(200), tiers).id, 'medium');
  assert.equal(selectDescriptionTier('a'.repeat(201), tiers).id, 'long');
  assert.equal(selectDescriptionTier('a'.repeat(20000), tiers).id, 'long');

  // 边界值改了，选择结果跟着改 —— 说明边界来自配置，不是写死的。
  const custom = {
    ...config,
    descriptionTiers: [
      {tier: 'short', maxChars: 10, bottomPx: 400},
      {tier: 'medium', maxChars: 30, bottomPx: 500},
      {tier: 'long', maxChars: null, bottomPx: 700},
    ],
    // 清掉平台级的按等级覆盖，让全局等级配置直接生效。
    platforms: {
      tiktok: {...config.platforms.tiktok, bottomByTier: {}},
      douyin: {...config.platforms.douyin, bottomByTier: {}},
    },
  };
  const short = resolveSafeArea(custom, {description: 'a'.repeat(9)});
  const medium = resolveSafeArea(custom, {description: 'a'.repeat(11)});
  const long = resolveSafeArea(custom, {description: 'a'.repeat(31)});
  assert.equal(short.descriptionTier, 'short');
  assert.equal(short.margins.bottom, 400);
  assert.equal(short.bottomSource, 'tier');
  assert.equal(medium.descriptionTier, 'medium');
  assert.equal(medium.margins.bottom, 500);
  assert.equal(long.descriptionTier, 'long');
  assert.equal(long.margins.bottom, 700);

  // 平台自己的 bottomByTier 优先于全局等级底距（平台可以单独调某一档）。
  const overridden = resolveSafeArea(config, {platform: 'douyin', description: 'a'.repeat(9)});
  assert.equal(overridden.margins.bottom, config.platforms.douyin.bottomByTier.short);
  assert.equal(overridden.bottomSource, 'platform');
});

/* -------------------------------------------------------------------------- *
 * 场景 7-9：标签靠边 / 贴底
 * -------------------------------------------------------------------------- */

test('场景：府贴着核心区最左侧时，文字块被收进核心区且不裁字', () => {
  const resolution = resolveSafeArea(config, {platform: 'tiktok', description: 'x'.repeat(20)});
  const placement = placeLabel(labelInput(resolution, provinceAt(6, 900)));

  assert.equal(placement.conflict, null, placement.conflict?.detail);
  assert.ok(labelFitsBounds(placement, resolution.labelRect));
  assert.ok(placement.panelRect.x0 >= resolution.labelRect.x0);
  assert.ok(placement.panelRect.x1 <= resolution.labelRect.x1);
  // 靠边时整块贴住核心区左沿（留出 EDGE_MARGIN），不是半个字出画。
  assert.equal(Math.round(placement.panelRect.x0), resolution.labelRect.x0 + EDGE_MARGIN);
  // 横向被收进来，纵向仍严格压住府的中心（府名那一行的正中）。
  assert.ok(Math.abs(placement.panelRect.y0 + LABEL_NAME_CENTER_Y - 900) < 0.5);
});

test('场景：文字块会压到右侧互动栏时，整体左移让开禁入区', () => {
  const resolution = resolveSafeArea(config, {platform: 'tiktok', description: 'x'.repeat(20)});
  // 显式给一个互动栏禁入区，不依赖平台右边距的当前默认值 —— 这里测的是
  // 「让开」这条规则本身，而不是某个平台的具体宽度。
  const keepOut = {x0: 900, y0: 650, x1: 1080, y1: 1580};
  const placement = placeLabel({
    bounds: provinceAt(resolution.canvas.width - 8, 1000),
    panelBounds: resolution.labelRect,
    keepOut,
  });

  assert.equal(placement.conflict, null, placement.conflict?.detail);
  assert.ok(labelFitsBounds(placement, resolution.labelRect));
  assert.ok(
    !overlaps(placement.panelRect, keepOut),
    `文字块 ${JSON.stringify(placement.panelRect)} 压住了禁入区 ${JSON.stringify(keepOut)}`,
  );
  // 文字块被推到禁入区左边，并如实记录偏移量。
  assert.ok(placement.panelRect.x1 <= keepOut.x0);
  assert.ok(placement.keepOutShiftPx > 0, '应记录为了让开互动栏而左移的像素');
});

test('场景：府贴着核心区底部时，文字仍压在府身上、不压进底部预留', () => {
  const resolution = resolveSafeArea(config, {platform: 'douyin', description: 'x'.repeat(260)});
  const bottomEdge = resolution.coreRect.y1;
  const province = provinceAt(540, bottomEdge - 70);
  const placement = placeLabel(labelInput(resolution, province));

  assert.equal(placement.conflict, null, placement.conflict?.detail);
  assert.ok(labelFitsBounds(placement, resolution.labelRect));
  assert.ok(placement.panelRect.y0 >= province.y0, '文字块完整落在府顶之下，没有飘到府外');
  assert.ok(placement.panelRect.y1 <= resolution.labelRect.y1);
  assert.ok(
    placement.panelRect.y1 <= resolution.canvas.height - resolution.margins.bottom,
    '标签不得进入底部预留带（抖音描述 + 系统导航栏）',
  );
});

/* -------------------------------------------------------------------------- *
 * 落位规则：水平中心对齐 + 第二行府名的中心 = 府的中心
 * -------------------------------------------------------------------------- */

test('落位：水平中心 = 府的中心，纵向第二行府名的中心也压在府中心上', () => {
  const resolution = resolveSafeArea(config, {platform: 'tiktok', description: 'x'.repeat(20)});
  const province = provinceAt(540, 1000, 300, 320);
  const placement = placeLabel(labelInput(resolution, province));

  const blockCenterX = (placement.panelRect.x0 + placement.panelRect.x1) / 2;
  assert.equal(Math.round(blockCenterX), Math.round((province.x0 + province.x1) / 2));
  assert.equal(placement.keepOutShiftPx, 0, '画面中央的府不应被推离中心');

  // 唯一的纵向铁律：府名那一行的视觉中心 = 府中心。
  const provinceCentreY = (province.y0 + province.y1) / 2;
  const nameCentreY = placement.panelRect.y0 + LABEL_NAME_CENTER_Y;
  assert.ok(
    Math.abs(nameCentreY - provinceCentreY) < 0.5,
    `府名中心 ${nameCentreY} 应压住府中心 ${provinceCentreY}`,
  );
});

test('落位：府比文字块还矮时，块对称地跨在府身上，不会整体掉到府下方', () => {
  const resolution = resolveSafeArea(config, {platform: 'tiktok', description: 'x'.repeat(20)});
  // 曼谷的真实尺度：83 x 56px，比 102px 高的三行文字还矮 —— 旧规则会在这种
  // 情况下把整块往下推，看起来就像数据掉进海面。
  const province = provinceAt(632, 955, 83, 56);
  const placement = placeLabel(labelInput(resolution, province));

  assert.equal(placement.conflict, null, placement.conflict?.detail);
  const centreY = 955;
  const nameCentreY = placement.panelRect.y0 + LABEL_NAME_CENTER_Y;
  assert.ok(Math.abs(nameCentreY - centreY) < 0.5, '府名中心仍严格压在府中心上');
  // 装不下就上下对称溢出，而不是单边往下溢。
  const above = centreY - placement.panelRect.y0;
  const below = placement.panelRect.y1 - centreY;
  assert.ok(Math.abs(above - below) < LABEL_BOX.height, `溢出应为对称（上 ${above} / 下 ${below}）`);
  assert.ok(placement.panelRect.y1 - province.y1 <= LABEL_BOX.height / 2 + 1, '块底不会甩到府下方一大截');
});

test('落位：府贴着核心区上沿时，文字块收进核心区而不是出画', () => {
  const resolution = resolveSafeArea(config, {platform: 'tiktok', description: 'x'.repeat(20)});
  // 府的上边几乎贴着核心区顶边，府中心 − 55 已经落到核心区之外。
  const province = {x0: 460, y0: resolution.coreRect.y0 + 10, x1: 620, y1: resolution.coreRect.y0 + 80};
  const placement = placeLabel(labelInput(resolution, province));

  assert.ok(labelFitsBounds(placement, resolution.labelRect));
  assert.equal(
    Math.round(placement.panelRect.y0),
    Math.round(resolution.labelRect.y0),
    '贴顶时整块被收进核心区上沿',
  );
});

test('落位：读数常驻后相邻小府撞车，后来的标签让位且互不重叠', () => {
  const resolution = resolveSafeArea(config, {platform: 'tiktok', description: 'x'.repeat(20)});
  // 模拟春武里 / 罗勇这种相邻小府：默认位几乎重叠。
  const first = provinceAt(760, 1020, 150, 120);
  const second = provinceAt(880, 1060, 150, 120);
  const firstPlacement = placeLabel(labelInput(resolution, first));
  const secondPlacement = placeLabel({
    ...labelInput(resolution, second),
    occupied: [firstPlacement.panelRect],
  });

  assert.ok(
    !overlaps(secondPlacement.panelRect, firstPlacement.panelRect),
    `第二个读数 ${JSON.stringify(secondPlacement.panelRect)} 仍压在第一个 ${JSON.stringify(firstPlacement.panelRect)} 上`,
  );
  // 让位有界：上下各一个文字块高度以内，不再无限往下平移。
  const anchoredY = (second.y0 + second.y1) / 2 - LABEL_NAME_CENTER_Y;
  const shift = Math.abs(secondPlacement.panelRect.y0 - anchoredY);
  assert.ok(shift <= LABEL_BOX.height + 0.5, `让位位移 ${shift}px 超出上限 ${LABEL_BOX.height}px`);
  // 让位后仍然贴着第二个府，没有甩到画面另一头。
  assert.ok(secondPlacement.panelRect.y0 >= second.y0);
  assert.ok(secondPlacement.panelRect.y0 <= second.y1 + LABEL_BOX.height);
});

test('落位：让不开时保持严格对齐（对齐优先于避让），残余重叠交给审计', () => {
  const resolution = resolveSafeArea(config, {platform: 'tiktok', description: 'x'.repeat(20)});
  // 上下左右都被占满：任何位移都撞车，此时必须回到「府名中心 = 府中心」。
  const province = provinceAt(540, 1000, 200, 160);
  const occupied = [
    {x0: 300, y0: 700, x1: 780, y1: 900},
    {x0: 300, y0: 901, x1: 780, y1: 1100},
    {x0: 300, y0: 1101, x1: 780, y1: 1300},
  ];
  const placement = placeLabel({...labelInput(resolution, province), occupied});

  const nameCentreY = placement.panelRect.y0 + LABEL_NAME_CENTER_Y;
  assert.ok(
    Math.abs(nameCentreY - 1000) <= LABEL_BOX.height,
    `对齐最多被让位推移一个文字块高度（实际 ${nameCentreY - 1000}px）`,
  );
});

test('落位：没有占用冲突时行为与旧规则一致（不受 occupied 空列表影响）', () => {
  const resolution = resolveSafeArea(config, {platform: 'tiktok', description: 'x'.repeat(20)});
  const province = provinceAt(540, 1000, 300, 320);
  const withOccupied = placeLabel({...labelInput(resolution, province), occupied: []});
  const without = placeLabel(labelInput(resolution, province));
  assert.deepEqual(withOccupied.panelRect, without.panelRect);
});

/* -------------------------------------------------------------------------- *
 * 场景 10：标签重叠
 * -------------------------------------------------------------------------- */

test('场景：两个排名标签重叠时能报出可定位的冲突', () => {
  const resolution = resolveSafeArea(config, {description: 'x'.repeat(20)});
  const a = {id: 'label:TH-10', component: 'ThailandMap/placeLabel', kind: 'panel', rect: {x0: 100, y0: 500, x1: 385, y1: 605}};
  const b = {id: 'label:TH-11', component: 'ThailandMap/placeLabel', kind: 'panel', rect: {x0: 300, y0: 560, x1: 585, y1: 665}};
  const issue = checkOverlap(a, b, resolution.contentGapPx);

  assert.ok(issue);
  assert.equal(issue.code, 'LABEL_OVERLAP');
  assert.equal(issue.elementId, 'label:TH-10');
  assert.ok(issue.detail.includes('label:TH-11'));
  assert.ok(issue.overflowPx > 0);

  // 分开的标签不该误报。
  assert.equal(
    checkOverlap(a, {...b, rect: {x0: 700, y0: 900, x1: 985, y1: 1005}}, resolution.contentGapPx),
    null,
  );

  // 两个距离很近的府（相邻锚点）在完整审计里也会被报出来。
  const audit = auditSafeAreaLayout({
    resolution,
    elements: [a, b],
    labelGapPx: resolution.contentGapPx,
  });
  assert.ok(audit.overlaps.length >= 1);
  assert.ok(audit.violatingIds.includes('label:TH-10'));
  assert.ok(audit.lines.some((line) => line.includes('重叠')));
});

/* -------------------------------------------------------------------------- *
 * 场景 11：泰语 / 中文 / 英文 / 表情 / 换行混合描述
 * -------------------------------------------------------------------------- */

test('场景：泰语、中文、英文、表情符号与换行混合的描述按字符数选档', () => {
  const mixed =
    '🇹🇭 Thailand Province Ranking อันดับ 1 กรุงเทพมหานคร\n' +
    '#泰国府级排名 #อันดับจังหวัด #ThailandRanking 🎬✨\n'.repeat(3);
  const chars = Array.from(mixed).length;

  const resolution = resolveSafeArea(config, {platform: 'tiktok', description: mixed});
  assert.equal(resolution.descriptionChars, chars);
  assert.equal(resolution.descriptionTier, chars <= 80 ? 'short' : chars <= 200 ? 'medium' : 'long');
  // 混合文本不会产生 NaN 矩形或额外告警。
  assert.deepEqual(resolution.warnings, []);
  assert.ok(Number.isFinite(resolution.coreRect.y1));

  // 同样的文案在抖音上走的是抖音那套配置（两套独立）。
  const douyin = resolveSafeArea(config, {platform: 'douyin', description: mixed});
  assert.equal(douyin.descriptionTier, resolution.descriptionTier);
  assert.equal(douyin.platform, 'douyin');
});

/* -------------------------------------------------------------------------- *
 * 场景 12：空描述 / 超长描述 / 异常配置
 * -------------------------------------------------------------------------- */

test('场景：描述缺失时回退到 short 档并给出警告', () => {
  const empty = resolveSafeArea(config, {platform: 'tiktok', description: ''});
  assert.equal(empty.descriptionTier, 'short');
  assert.equal(empty.descriptionChars, 0);
  assert.equal(empty.margins.bottom, 150);
  assert.ok(empty.warnings.some((warning) => warning.includes('发布描述缺失')));

  const missing = resolveSafeArea(config, {});
  assert.equal(missing.descriptionTier, 'short');
  assert.ok(missing.warnings.some((warning) => warning.includes('发布描述缺失')));
  // 平台也没给 → 用 defaultPlatform。
  assert.equal(missing.platform, config.defaultPlatform);
});

test('场景：超长描述落到无上限档，且不会把画布吃光', () => {
  const huge = resolveSafeArea(config, {
    platform: 'douyin',
    description: 'อันดับ'.repeat(4000),
  });
  assert.equal(huge.descriptionTier, 'long');
  assert.equal(huge.margins.bottom, 600);
  assert.ok(huge.coreRect.y1 > 0 && huge.coreRect.y1 < huge.canvas.height);
  assert.ok(huge.labelRect.y1 > huge.labelRect.y0);
});

test('场景：异常配置回退到安全默认值并逐条告警', () => {
  const broken = {
    version: 123,
    canvas: {width: -10, height: 'tall'},
    defaultPlatform: 'weibo',
    contentGapPx: -5,
    descriptionTiers: 'oops',
    platforms: {
      tiktok: {
        margins: {top: -100, bottom: 'lots', left: null, right: 180},
        bottomByTier: {short: -1},
        interactiveKeepOut: {x: 900, y: 650, width: 0, height: 930},
      },
      // douyin 整块缺失 → 用内置默认值补齐，但不会串到 tiktok。
    },
  };

  const {config: normalized, warnings} = normalizeSafeAreaConfig(broken);
  assert.ok(warnings.length >= 4, `至少 4 条告警，实际 ${warnings.length}：${warnings.join(' / ')}`);
  assert.equal(normalized.canvas.width, DEFAULT_SAFE_AREA_CONFIG.canvas.width);
  assert.equal(normalized.defaultPlatform, 'tiktok');
  assert.equal(normalized.contentGapPx, DEFAULT_SAFE_AREA_CONFIG.contentGapPx);
  assert.deepEqual(
    normalized.tiers.map((tier) => tier.id),
    ['short', 'medium', 'long'],
  );

  const resolution = resolveSafeArea(broken, {platform: 'weibo', description: 'x'.repeat(10)});
  assert.equal(resolution.platform, 'tiktok');
  assert.ok(resolution.warnings.some((warning) => warning.includes('平台取值非法')));
  // 负的 top 回退成内置默认值，而不是把安全区压成负数。
  assert.equal(resolution.margins.top, DEFAULT_SAFE_AREA_CONFIG.platforms.tiktok.margins.top);
  assert.ok(resolution.coreRect.y1 > resolution.coreRect.y0);
  assert.ok(resolution.labelRect.x1 > resolution.labelRect.x0);
});

test('场景：预留大到把安全区压空时收敛并告警', () => {
  const greedy = {
    ...config,
    platforms: {
      ...config.platforms,
      tiktok: {
        ...config.platforms.tiktok,
        margins: {top: 1500, bottom: 1500, left: 900, right: 900},
      },
    },
  };
  const resolution = resolveSafeArea(greedy, {platform: 'tiktok', description: 'x'.repeat(10)});
  assert.ok(resolution.warnings.some((warning) => warning.includes('超过画布')));
  assert.ok(resolution.coreRect.x1 > resolution.coreRect.x0);
  assert.ok(resolution.coreRect.y1 > resolution.coreRect.y0);
  assert.ok(resolution.labelRect.x1 > resolution.labelRect.x0);
});

/* -------------------------------------------------------------------------- *
 * 检测函数本身
 * -------------------------------------------------------------------------- */

test('越界检测给出方向、像素与所属组件', () => {
  const resolution = resolveSafeArea(config, {description: 'x'.repeat(10)});
  const inside = {
    id: 'label:TH-10',
    component: 'ThailandMap/placeLabel',
    kind: 'panel',
    rect: {x0: 200, y0: 400, x1: 400, y1: 500},
  };
  assert.equal(checkBounds(inside, resolution.coreRect), null);

  // 用当前生效的四边预留反推一个左上越界的元素，默认值再调也不会让断言失效。
  const outside = {
    ...inside,
    rect: {x0: resolution.margins.left - 10, y0: resolution.margins.top - 60, x1: 120, y1: 130},
  };
  const issue = checkBounds(outside, resolution.coreRect);
  assert.ok(issue);
  assert.equal(issue.code, 'OUT_OF_CORE');
  assert.deepEqual(issue.directions.sort(), ['left', 'top']);
  assert.equal(
    issue.overflowPx,
    Math.max(resolution.margins.left - outside.rect.x0, resolution.margins.top - outside.rect.y0),
  );
  assert.equal(issue.elementId, 'label:TH-10');
  assert.equal(issue.component, 'ThailandMap/placeLabel');
  assert.ok(issue.detail.includes('TH-10'));
});

test('右侧互动栏禁入区检测只约束重要内容，不约束地图底图', () => {
  const resolution = resolveSafeArea(config, {description: 'x'.repeat(10)});
  const gapRect = resolution.interactiveGapRect;
  // 贴着当前生效的禁入区放标签，右边距默认值再调也能命中。
  const conflictRect = {
    x0: gapRect.x0 + 1,
    y0: 700,
    x1: Math.min(gapRect.x1, gapRect.x0 + 20),
    y1: 800,
  };
  const conflict = {
    id: 'label:TH-10',
    component: 'ThailandMap/placeLabel',
    kind: 'panel',
    rect: conflictRect,
  };
  const issue = checkKeepOut(conflict, resolution.interactiveGapRect);
  assert.ok(issue);
  assert.equal(issue.code, 'IN_KEEP_OUT');
  assert.equal(issue.severity, 'error');
  assert.ok(issue.detail.includes('互动栏'));

  // 底图允许延伸到画布边缘，所以带 allowKeepOut 的元素不报。
  assert.equal(
    checkKeepOut({...conflict, allowKeepOut: true, kind: 'map'}, resolution.interactiveGapRect),
    null,
  );
  // 没有禁入区的平台配置 → 不报。
  assert.equal(checkKeepOut(conflict, null), null);
});

test('统一审计同时报告越界、禁入与标签重叠', () => {
  const resolution = resolveSafeArea(config, {description: 'x'.repeat(120)});
  const gapRect = resolution.interactiveGapRect;
  // 贴着当前生效的禁入区构造冲突，右边距默认值再调也能命中。
  const keepOutConflict = {
    x0: gapRect.x0 + 1,
    y0: 700,
    x1: Math.min(gapRect.x1, gapRect.x0 + 20),
    y1: 800,
  };
  const audit = auditSafeAreaLayout({
    resolution,
    elements: [
      {id: 'header:title', component: 'video/header', kind: 'text', rect: resolution.coreRect},
      {
        id: 'label:TH-10',
        component: 'ThailandMap/placeLabel',
        kind: 'panel',
        rect: keepOutConflict,
      },
      {
        id: 'label:TH-11',
        component: 'ThailandMap/placeLabel',
        kind: 'panel',
        rect: {x0: 20, y0: 10, x1: 120, y1: 60},
      },
    ],
    labelGapPx: resolution.contentGapPx,
  });

  assert.equal(audit.ok, false);
  assert.ok(audit.issues.some((issue) => issue.code === 'IN_KEEP_OUT'));
  assert.ok(audit.issues.some((issue) => issue.code === 'OUT_OF_LABEL_RECT'));
  assert.ok(audit.violatingIds.includes('label:TH-11'));
  assert.ok(audit.lines.length >= 2);
  // 诊断可打印、可定位。
  assert.ok(audit.lines.every((line) => /[\u4e00-\u9fa5]/.test(line)));
});

test('describeSafeArea 输出平台、等级、四边预留与矩形坐标', () => {
  const resolution = resolveSafeArea(config, {platform: 'douyin', description: 'x'.repeat(150)});
  const lines = describeSafeArea(resolution).join('\n');
  assert.ok(lines.includes('抖音'));
  assert.ok(lines.includes('medium'));
  assert.ok(lines.includes('初始估值'));
  assert.ok(lines.includes('核心安全区'));
  assert.ok(lines.includes('顶部导航'));
  assert.ok(lines.includes('中间核心内容'));
  assert.ok(lines.includes('禁入区'));
  assert.ok(lines.includes('配置版本'));
  // 简化后日志里不再把「标签安全带」当成一个独立分区。
  assert.equal(lines.includes('标签安全区'), false);
});

/* -------------------------------------------------------------------------- *
 * 平台隔离
 * -------------------------------------------------------------------------- */

test('平台配置互相隔离：改抖音不影响 TikTok，反之亦然', () => {
  const custom = {
    ...config,
    platforms: {
      ...config.platforms,
      douyin: {
        ...config.platforms.douyin,
        margins: {top: 320, bottom: 700, left: 96, right: 240},
        bottomByTier: {short: 700, medium: 760, long: 820},
        interactiveKeepOut: {x: 840, y: 520, width: 200, height: 1100},
      },
    },
  };

  const tiktok = resolveSafeArea(custom, {platform: 'tiktok', description: 'x'.repeat(10)});
  const douyin = resolveSafeArea(custom, {platform: 'douyin', description: 'x'.repeat(10)});

  assert.deepEqual(tiktok.margins, config.platforms.tiktok.margins);
  assert.deepEqual(douyin.margins, {top: 320, bottom: 700, left: 96, right: 240});
  assert.equal(tiktok.interactiveRect.x0, tiktok.canvas.width - config.platforms.tiktok.margins.right);
  assert.equal(douyin.interactiveRect.x0, 840);
  // 两个平台各自独立解析，不会共享缓存出来的矩形对象。
  assert.notEqual(tiktok.coreRect, douyin.coreRect);
});

/* -------------------------------------------------------------------------- *
 * 接入取景 / 渲染
 * -------------------------------------------------------------------------- */

test('安全区接入取景：取景基准与标签边界都按平台配置收敛', () => {
  const short = resolveSafeArea(config, {platform: 'tiktok', description: 'x'.repeat(10)});
  const long = resolveSafeArea(config, {platform: 'tiktok', description: 'x'.repeat(300)});

  const viewOf = (resolution) =>
    resolveViewport(geojson, EAST, {}, MAP_STAGE, {
      mapRect: resolution.mapRect,
      labelRect: resolution.labelRect,
      keepOutRect: resolution.interactiveGapRect,
    });

  const viewShort = viewOf(short);
  const viewLong = viewOf(long);

  assert.deepEqual(viewShort.mapRect, short.coreRect);
  assert.equal(viewShort.labelRect.x1, short.labelRect.x1);
  assert.equal(viewShort.keepOutRect.x0, short.interactiveGapRect.x0);
  // TikTok 三档统一 150px：预留等高，视野不再随描述长度变化。
  assert.equal(short.margins.bottom, 150);
  assert.equal(long.margins.bottom, 150);
  assert.equal(viewLong.rect.y1, viewShort.rect.y1);
  // 但排名区域仍然全部在画面内：安全区不会让内容消失。
  assert.equal(viewShort.coverage, 1);
  assert.deepEqual(viewShort.droppedIds, []);
  assert.equal(viewLong.coverage, 1);
});

test('取景矩形恒等于核心区：不同平台与描述档位都只有一个矩形', () => {
  for (const platform of PLATFORMS) {
    for (const chars of [10, 120, 300]) {
      const resolution = resolveSafeArea(config, {platform, description: 'x'.repeat(chars)});
      assert.deepEqual(resolution.mapRect, resolution.coreRect);
      assert.deepEqual(resolution.labelRect, resolution.coreRect);
    }
  }
  // 取景端拿到的矩形就是核心区，文字与地图形状共用一条边界。
  const short = resolveSafeArea(config, {platform: 'tiktok', description: 'x'.repeat(10)});
  const view = resolveViewport(geojson, EAST, {}, MAP_STAGE, {
    mapRect: short.mapRect,
    labelRect: short.labelRect,
    keepOutRect: short.interactiveGapRect,
  });
  assert.deepEqual(view.mapRect, short.coreRect);
  assert.equal(view.coverage, 1);
  assert.deepEqual(view.droppedIds, []);
});

test('真实排名数据：第 1 名曼谷的读数压在府中心上，不再掉到府下方的海面', () => {
  const rankings = JSON.parse(
    fs.readFileSync(path.join(root, 'public', 'data', 'rankings.json'), 'utf8'),
  );
  const resolution = resolveSafeArea(config, {platform: 'tiktok'});
  const view = resolveViewport(geojson, rankings.map((row) => row.provinceId), {}, MAP_STAGE, {
    mapRect: resolution.mapRect,
    labelRect: resolution.labelRect,
    keepOutRect: resolution.interactiveGapRect,
  });

  // 与渲染端同一套顺序：按名次落位（解说倒序 5→1，但布局顺序恒为 1→5）。
  const occupied = [];
  const placed = new Map();
  for (const diagnostic of [...view.diagnostics].sort((a, b) => a.order - b.order)) {
    const [[x0, y0], [x1, y1]] = diagnostic.bboxPx;
    const placement = placeLabel({
      bounds: {x0, y0, x1, y1},
      panelBounds: view.labelRect,
      keepOut: view.keepOutRect ?? null,
      occupied,
    });
    occupied.push(placement.panelRect);
    placed.set(diagnostic.provinceId, {placement, bbox: diagnostic.bboxPx});
  }

  // 曼谷只有 83x56px，比三行文字块（102px）还矮 —— 曾经整块被推到府中心以下。
  const bangkok = placed.get('TH-10');
  assert.ok(bangkok, '第 1 名曼谷必须参与落位');
  const centreY = (bangkok.bbox[0][1] + bangkok.bbox[1][1]) / 2;
  assert.ok(
    Math.abs(bangkok.placement.panelRect.y0 + LABEL_NAME_CENTER_Y - centreY) < 0.5,
    `曼谷的府名中心应压在府中心 ${centreY} 上`,
  );
  assert.ok(
    bangkok.placement.panelRect.y1 - bangkok.bbox[1][1] <= LABEL_BOX.height / 2,
    '曼谷的块底最多溢出半个块高，不再整块挂到府下方的海面',
  );

  // 每个府最多被让位推移一个文字块高度，读数不会飘到画面另一头。
  for (const [provinceId, {placement, bbox}] of placed) {
    const anchorY = (bbox[0][1] + bbox[1][1]) / 2 - LABEL_NAME_CENTER_Y;
    assert.ok(
      Math.abs(placement.panelRect.y0 - anchorY) <= LABEL_BOX.height + 0.5,
      `${provinceId} 的让位位移超出上限`,
    );
  }
});

test('不传安全区时取景行为与原来一致（向后兼容）', () => {
  const legacy = resolveViewport(geojson, EAST, {}, MAP_STAGE);

  // 没有安全区时，viewport 不带那两个字段 —— 旧调用方拿到的结构没变。
  assert.equal(legacy.mapRect, undefined);
  assert.equal(legacy.keepOutRect, undefined);

  // 取景矩形仍然取自内置的标题/页脚带（再叠加 preset padding），
  // 也就是这次改动**没有**悄悄改变默认布局。
  const span = Math.min(
    MAP_STAGE.width - MAP_SAFE_INSET.left - MAP_SAFE_INSET.right,
    MAP_STAGE.height - MAP_SAFE_INSET.top - MAP_SAFE_INSET.bottom,
  );
  const extra = Math.round(0.06 * span); // balanced preset 的默认 padding
  assert.equal(legacy.rect.x0, MAP_SAFE_INSET.left + extra);
  assert.equal(legacy.rect.y1, MAP_STAGE.height - MAP_SAFE_INSET.bottom - extra);
  assert.equal(legacy.labelRect.x0, 0);
  assert.equal(legacy.labelRect.y0, MAP_OVERLAY_BANDS.top);
  assert.equal(legacy.labelRect.y1, MAP_STAGE.height - MAP_OVERLAY_BANDS.bottom);
});

test('正式渲染的 props 不含调试遮罩开关，遮罩只在显式开启时渲染', () => {
  assert.equal(isDebugOverlayEnabled({}), false);
  assert.equal(isDebugOverlayEnabled({title: 'x', ranking: []}), false);
  assert.equal(isDebugOverlayEnabled({debugSafeArea: false}), false);
  assert.equal(isDebugOverlayEnabled({debugSafeArea: 'yes'}), false);
  assert.equal(isDebugOverlayEnabled({debugSafeArea: true}), true);

  // 生成路径写出的 render props 里必须没有这个字段。
  const serverSource = fs.readFileSync(
    path.join(root, 'scripts', 'web-server.mjs'),
    'utf8',
  );
  const start = serverSource.indexOf('const renderProps = {');
  const end = serverSource.indexOf('renderPropsPath,', start);
  assert.ok(start > 0 && end > start, '找不到 renderProps 代码块');
  const block = serverSource.slice(start, end);
  assert.ok(!/debugSafeArea\s*:/.test(block), 'renderProps 里不应出现 debugSafeArea');
  // 同时确认安全区确实接进了渲染（否则上面那条断言会变成空谈）。
  assert.ok(/safeArea:/.test(block));
  assert.ok(/platform:/.test(block));
});

/* -------------------------------------------------------------------------- *
 * 配置加载
 * -------------------------------------------------------------------------- */

test('配置文件按 TTS 同一套约定加载，坏配置只降级不改行为', () => {
  const loaded = loadSafeAreaConfig(root);
  assert.equal(loaded.warning, null);
  assert.ok(loaded.configPath.endsWith('safe-area.config.json'));
  assert.equal(loaded.config.version, config.version);
  assert.ok(loaded.config.platforms.tiktok && loaded.config.platforms.douyin);

  const previous = process.env.SAFE_AREA_CONFIG_PATH;
  const scratchDir = path.join(root, 'out', '__safe-area-test');
  fs.mkdirSync(scratchDir, {recursive: true});

  try {
    // 覆盖路径不存在 → 回退到 src/config（与 TTS 加载器同一套回退逻辑）。
    process.env.SAFE_AREA_CONFIG_PATH = 'config/does-not-exist.json';
    const fallback = loadSafeAreaConfig(root);
    assert.equal(fallback.warning, null);
    assert.ok(fallback.configPath.endsWith('safe-area.config.json'));
    assert.equal(fallback.config.version, config.version);

    // 覆盖路径存在但内容坏掉 → 告警 + null 配置，调用方回退到内置默认值。
    const brokenPath = path.join(scratchDir, 'broken.json');
    fs.writeFileSync(brokenPath, '{ not json', 'utf8');
    process.env.SAFE_AREA_CONFIG_PATH = path.relative(root, brokenPath);
    const broken = loadSafeAreaConfig(root);
    assert.equal(broken.config, null);
    assert.ok(broken.warning.includes('无法解析'), broken.warning);

    // 完全没有配置文件 → 告警 + null 配置。
    const emptyRoot = path.join(scratchDir, 'no-config-root');
    fs.mkdirSync(emptyRoot, {recursive: true});
    const missing = loadSafeAreaConfig(emptyRoot);
    assert.equal(missing.config, null);
    assert.ok(missing.warning.includes('未找到安全区配置文件'));

    // 两种情况都必须能安全降级：仍然是可用的默认布局，不是"没有安全区"。
    const resolution = resolveSafeArea(missing.config, {platform: 'douyin'});
    assert.equal(resolution.platform, 'douyin');
    assert.equal(
      resolution.margins.bottom,
      DEFAULT_SAFE_AREA_CONFIG.platforms.douyin.margins.bottom,
    );
    assert.equal(resolution.provenance, 'initial-estimate');
    // 没给平台时用内置默认平台。
    assert.equal(
      resolveSafeArea(missing.config, {description: 'x'}).platform,
      DEFAULT_SAFE_AREA_CONFIG.defaultPlatform,
    );
  } finally {
    if (previous === undefined) delete process.env.SAFE_AREA_CONFIG_PATH;
    else process.env.SAFE_AREA_CONFIG_PATH = previous;
    fs.rmSync(scratchDir, {recursive: true, force: true});
  }
});

test('标签盒子尺寸与落位结果自洽', () => {
  const resolution = resolveSafeArea(config, {description: 'x'.repeat(10)});
  const province = provinceAt(700, 800);
  const placement = placeLabel(labelInput(resolution, province));
  assert.equal(
    Math.round(placement.panelRect.x1 - placement.panelRect.x0),
    LABEL_BOX.width,
  );
  assert.equal(
    Math.round(placement.panelRect.y1 - placement.panelRect.y0),
    LABEL_BOX.height,
  );
  // anchor 是府的中心，文字块的水平基准跟着它走。
  assert.equal(Math.round(placement.anchor[0]), 700);
  assert.equal(Math.round(placement.anchor[1]), 800);
});

/* -------------------------------------------------------------------------- *
 * 四分区模型：配置只写四个区，其余矩形都是派生量
 * -------------------------------------------------------------------------- */

test('配置只定义四个分区：互动栏横向范围由右边距推导，不再重复写 x/width', () => {
  for (const platform of PLATFORMS) {
    const raw = config.platforms[platform];
    assert.equal(raw.interactiveKeepOut.x, undefined);
    assert.equal(raw.interactiveKeepOut.width, undefined);

    const resolution = resolveSafeArea(config, {platform, description: 'x'.repeat(10)});
    assert.ok(resolution.interactiveRect);
    assert.equal(
      resolution.interactiveRect.x0,
      resolution.canvas.width - resolution.margins.right,
    );
    assert.equal(resolution.interactiveRect.x1, resolution.canvas.width);
    assert.equal(resolution.interactiveRect.y0, raw.interactiveKeepOut.y);
    assert.equal(
      resolution.interactiveRect.y1,
      raw.interactiveKeepOut.y + raw.interactiveKeepOut.height,
    );

    // 同一个事实只有一处来源：改右边距，互动栏跟着动。
    const wider = {
      ...config,
      platforms: {
        ...config.platforms,
        [platform]: { ...raw, margins: {...raw.margins, right: 240} },
      },
    };
    const moved = resolveSafeArea(wider, {platform, description: 'x'.repeat(10)});
    assert.equal(moved.interactiveRect.x0, moved.canvas.width - 240);
  }
});

test('随包配置、内置默认值与版本号一致：缺配置文件时不会悄悄换构图', () => {
  assert.equal(config.version, SAFE_AREA_CONFIG_VERSION);
  for (const platform of PLATFORMS) {
    assert.deepEqual(
      DEFAULT_SAFE_AREA_CONFIG.platforms[platform].margins,
      config.platforms[platform].margins,
    );
    assert.deepEqual(
      DEFAULT_SAFE_AREA_CONFIG.platforms[platform].bottomByTier,
      config.platforms[platform].bottomByTier,
    );
  }
  const fromFile = resolveSafeArea(config, {description: 'x'.repeat(10)});
  const fromDefaults = resolveSafeArea(null, {description: 'x'.repeat(10)});
  assert.deepEqual(fromDefaults.mapRect, fromFile.mapRect);
  assert.deepEqual(fromDefaults.coreRect, fromFile.coreRect);
  assert.deepEqual(fromDefaults.interactiveRect, fromFile.interactiveRect);
});

test('取景矩形统一为核心区：渲染端、配置说明与文档说法一致', () => {
  const video = fs.readFileSync(
    path.join(root, 'src', 'video', 'ThailandRankingVideo.tsx'),
    'utf8',
  );
  assert.ok(/fitRect:\s*design\.core/.test(video), '渲染端取景目标应是核心区');
  assert.ok(config.note.join('\n').includes('mapRect 恒等于 coreRect'));
  const doc = fs.readFileSync(path.join(root, 'SAFE_AREA.md'), 'utf8');
  assert.ok(doc.includes('fitRect（= coreRect）'));
  assert.equal(doc.includes('fitRect（= mapRect）'), false);
});

test('预览遮罩只画四分区：不再有独立的禁入区框', () => {
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const overlay = fs.readFileSync(
    path.join(root, 'src', 'video', 'components', 'SafeAreaOverlay.tsx'),
    'utf8',
  );
  assert.equal(/safe-keepout/.test(html), false);
  assert.equal(/interactiveRect/.test(overlay), false);
  assert.equal(/标签安全区|内框（标签安全带）/.test(html), false);
  assert.equal(/rect class="frame"/.test(html), false, '不应再有旧取景框');
  // 旧的安全区取景虚线框已删除；现在唯一的虚线属于 4 分运镜的 4 个分区框。
  assert.equal(
    (html.match(/stroke-dasharray/g) || []).length,
    1,
    '只允许 4 分运镜的分区虚线框',
  );
  assert.ok(
    /\.map rect\.zone-rect\s*\{[^}]*stroke-dasharray/s.test(html),
    '虚线只用于 .zone-rect',
  );
  assert.ok(html.includes('顶部导航'));
  assert.ok(html.includes('核心排名内容'));
});

test('取景参数只有一组 coreMargins：历史的两套位移/间距叠加不能复活', () => {
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'scripts', 'web-server.mjs'), 'utf8');
  const both = html + server;
  // 两套历史覆盖参数（位移滑块 / 四边间距）及其叠加逻辑不能复活；
  // 现在的唯一入口是 coreMargins，直接在 resolveSafeArea 里覆盖四分区边界。
  assert.equal(
    /labelBandAdjust|bandLeft|applyBandAdjust|readBandAdjust|frameGap|applyFrameGaps|readFrameGaps/.test(both),
    false,
  );
  assert.ok(both.includes('coreMargins'), '四分区边界应通过 coreMargins 调整');
  assert.equal(/border: 1px dashed/.test(html), false, '手机屏幕外框应是实线');
  assert.equal(/rect class="frame"/.test(html), false, '不应再有旧取景框');
  assert.equal(
    (both.match(/stroke-dasharray/g) || []).length,
    1,
    '只允许 4 分运镜的分区虚线框',
  );
  assert.equal(/mapBleed/.test(fs.readFileSync(configPath, 'utf8')), false, '底图出血参数已删除');
  // 服务端两处链路直接 resolveSafeAreaFor，不再二次加工取景矩形。
  assert.ok((server.match(/resolveSafeAreaFor\(/g) || []).length >= 2);
  const previewBlock = server.slice(
    server.indexOf('if (req.method === "POST" && pathname === "/api/framing/preview")'),
    server.indexOf('if (req.method === "POST" && pathname === "/api/generate")'),
  );
  assert.ok(
    previewBlock.includes('        safeArea,'),
    '预览响应必须回传同一份 safeArea',
  );
  const resolution = resolveSafeArea(config, {platform: 'tiktok', description: 'x'.repeat(10)});
  assert.deepEqual(resolution.mapRect, resolution.coreRect);
});

test('coreMargins：四边覆盖同时驱动核心框、取景矩形、压暗带与互动栏', () => {
  const base = resolveSafeArea(config, {platform: 'tiktok', description: 'x'.repeat(10)});
  assert.equal(base.coreMarginsApplied, false);
  assert.deepEqual(base.mapRect, base.coreRect);

  const adjusted = resolveSafeArea(config, {
    platform: 'tiktok',
    description: 'x'.repeat(10),
    coreMargins: {top: 300, bottom: 520, left: 120, right: 240},
  });
  assert.equal(adjusted.coreMarginsApplied, true);
  assert.deepEqual(adjusted.margins, {top: 300, bottom: 520, left: 120, right: 240});
  assert.equal(adjusted.coreRect.x0, 120);
  assert.equal(adjusted.coreRect.y0, 300);
  assert.equal(adjusted.coreRect.y1, 1920 - 520);
  // 手动调右边距时互动栏横向同步跟随，核心框右边界只再退一个 contentGapPx。
  assert.equal(adjusted.interactiveRect.x0, 1080 - 240);
  assert.equal(adjusted.interactiveRect.x1, 1080);
  assert.equal(adjusted.coreRect.x1, 1080 - 240 - config.contentGapPx);
  // 唯一的取景矩形与文字边界都等于核心框。
  assert.deepEqual(adjusted.mapRect, adjusted.coreRect);
  assert.deepEqual(adjusted.labelRect, adjusted.coreRect);
  // 四条压暗带同样来自这一组值，不另造边界。
  assert.equal(adjusted.topBandRect.y1, 300);
  assert.equal(adjusted.bottomBandRect.y0, 1920 - 520);
  assert.equal(adjusted.leftBandRect.x1, 120);
  assert.equal(adjusted.rightBandRect.x0, 1080 - 240);

  // 只改一条边时其余三边保持派生值，互动栏仍然跟着右边走。
  const onlyRight = resolveSafeArea(config, {
    platform: 'tiktok',
    description: 'x'.repeat(10),
    coreMargins: {right: 240},
  });
  assert.equal(onlyRight.coreMarginsApplied, true);
  assert.equal(onlyRight.margins.top, base.margins.top);
  assert.equal(onlyRight.margins.bottom, base.margins.bottom);
  assert.equal(onlyRight.margins.left, base.margins.left);
  assert.equal(onlyRight.interactiveRect.x0, 1080 - 240);
  assert.deepEqual(onlyRight.mapRect, onlyRight.coreRect);
});

test('coreMargins：优先于描述分档，非法值逐条告警，过大值收敛', () => {
  const longDescription = 'x'.repeat(260);
  // 抖音 long 档默认 600px，手动给的 500px 必须赢，否则「调了没反应」。
  const overridden = resolveSafeArea(config, {
    platform: 'douyin',
    description: longDescription,
    coreMargins: {bottom: 500},
  });
  assert.equal(overridden.descriptionTier, 'long');
  assert.equal(overridden.margins.bottom, 500);
  assert.equal(overridden.coreMarginsApplied, true);
  assert.equal(overridden.coreRect.y1, 1920 - 500);

  // 非法值只忽略该边，不牵连其余边，也不产生坏布局。
  const bad = resolveSafeArea(config, {
    platform: 'tiktok',
    description: 'x'.repeat(10),
    coreMargins: {top: -5, bottom: 'abc', left: Infinity, right: 200},
  });
  const pristine = resolveSafeArea(config, {platform: 'tiktok', description: 'x'.repeat(10)});
  assert.equal(bad.margins.top, pristine.margins.top);
  assert.equal(bad.margins.bottom, pristine.margins.bottom);
  assert.equal(bad.margins.left, pristine.margins.left);
  assert.equal(bad.margins.right, 200);
  assert.equal(bad.coreMarginsApplied, true);
  for (const side of ['top', 'bottom', 'left']) {
    assert.ok(
      bad.warnings.some((line) => line.includes(`coreMargins.${side}`)),
      `${side} 非法应逐条告警`,
    );
  }

  // 非对象 / 空对象都视为「没有手动调整」，回到默认派生。
  const notObject = resolveSafeArea(config, {
    platform: 'tiktok', description: 'x'.repeat(10), coreMargins: 42,
  });
  assert.equal(notObject.coreMarginsApplied, false);
  assert.deepEqual(notObject.margins, pristine.margins);
  assert.ok(notObject.warnings.some((line) => line.includes('coreMargins 必须是')));
  const empty = resolveSafeArea(config, {
    platform: 'tiktok', description: 'x'.repeat(10), coreMargins: {},
  });
  assert.equal(empty.coreMarginsApplied, false);
  assert.deepEqual(empty.coreRect, pristine.coreRect);

  // 超过画布 45% 的边由既有收敛逻辑处理，不会把画面吃光。
  const huge = resolveSafeArea(config, {
    platform: 'tiktok', description: 'x'.repeat(10), coreMargins: {top: 9999},
  });
  assert.equal(huge.margins.top, Math.floor(1920 * 0.45));
  assert.ok(huge.warnings.some((line) => line.includes('45%')));
  assert.ok(huge.coreRect.y1 - huge.coreRect.y0 > 0);
});

test('核心框四边控件：预览图右侧每个参数单独成行，预览与成片同源', () => {
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'scripts', 'web-server.mjs'), 'utf8');
  // 上 / 下 / 左 / 右各是一个独立的 label 行，容器是纵向 flex。
  for (const id of ['coreTop', 'coreBottom', 'coreLeft', 'coreRight']) {
    assert.ok(
      new RegExp(`<label>[^<]*<input id="${id}"`).test(html),
      `${id} 应单独成行`,
    );
  }
  assert.ok(
    /\.core-margins-grid\s*\{[^}]*flex-direction:\s*column/.test(html),
    '四个参数应纵向逐行排布',
  );
  assert.ok(/class="framing-side"/.test(html) && /class="preview-col"/.test(html));
  // 预览与成片两条请求都送同一组值；服务端透传给 resolveSafeArea。
  assert.equal((html.match(/coreMargins:\s*coreMarginsState\(\)/g) || []).length, 2);
  assert.ok(/coreMargins:\s*body\?\.coreMargins/.test(server));
  assert.equal(
    (server.match(/resolveSafeAreaFor\(/g) || []).length >= 2,
    true,
    '预览与生成都走同一个安全区入口',
  );
  // 核心框常驻绘制，画的是服务端返回的 coreRect，与遮罩开关无关。
  assert.ok(/class="safe-core"/.test(html));
  assert.ok(/scaleSafeRect\(safeArea\.coreRect/.test(html));
  assert.ok(/重置为平台默认/.test(html));
  // 配置版本号与代码常量一致。
  assert.equal(config.version, SAFE_AREA_CONFIG_VERSION);
  const doc = fs.readFileSync(path.join(root, 'SAFE_AREA.md'), 'utf8');
  assert.ok(doc.includes(`\`${config.version}\``), '文档版本号应与配置一致');
  assert.ok(doc.includes('coreMargins'));
});

test('预览参数列窄化：不再有硬 min-width 撑出横向滚动，取景参数三个一排', () => {
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  // 三处曾把参数列顶宽的硬下限必须消失；图列自适应、参数列固定 160px。
  assert.equal(/\.framing-side\s*\{[^}]*min-width:\s*260px/.test(html), false);
  assert.equal(/\.framing-info\s*\{[^}]*min-width:\s*260px/.test(html), false);
  assert.equal(/\.preview-col\s*\{[^}]*min-width:\s*300px/.test(html), false);
  assert.equal(/\.preview-col\s*\{[^}]*width:\s*56%/.test(html), false);
  assert.ok(/\.framing-side\s*\{[^}]*flex:\s*0 0 160px/.test(html));
  assert.ok(/\.preview-col\s*\{[^}]*flex:\s*1 1 auto/.test(html));
  // 「4 / 地图取景」参数三个一排；select 必须能收缩，否则被最长 option 撑开列。
  assert.ok(/class="field-grid framing-main"/.test(html));
  assert.ok(
    /\.card\.row\.actions \.framing-main\s*\{[^}]*repeat\(3,\s*minmax\(0,\s*1fr\)\)/.test(html),
    '取景参数应三个一排',
  );
  assert.ok(/\.card\.row\.actions select\s*\{[^}]*min-width:\s*0/.test(html));
  assert.ok(/\.card\.row\.actions \.field label\s*\{[^}]*font-size:\s*9px/.test(html));
  // 窄屏要有单列降级，避免三列在小视口里挤坏。
  assert.ok(
    /@media \(max-width: 800px\)[\s\S]*?\.card\.row\.actions \.framing-main\s*\{\s*grid-template-columns:\s*1fr/.test(html),
  );
});

/* -------------------------------------------------------------------------- *
 * 默认参数（2026-11-07.4）：预览页、配置、服务端取景默认值同源
 * -------------------------------------------------------------------------- */

test('默认参数：四边 100/150/10/10、主体右移 0px、取景远近 100% 三处一致', () => {
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const viewportSource = fs.readFileSync(
    path.join(root, 'src', 'framing', 'resolveViewport.ts'),
    'utf8',
  );

  // 「2 / 地图取景预览」右侧四个输入框的初始值 = 平台默认四边。
  const defaults = {coreTop: 100, coreBottom: 150, coreLeft: 10, coreRight: 10};
  for (const [id, value] of Object.entries(defaults)) {
    assert.ok(
      new RegExp(`<input id="${id}"[^>]*value="${value}"`).test(html),
      `${id} 初始值应为 ${value}`,
    );
  }
  assert.ok(
    /tiktok:\s*\{top:\s*100,\s*bottom:\s*150,\s*left:\s*10,\s*right:\s*10\}/.test(html),
    '前端「重置为平台默认」的值应与配置一致',
  );
  assert.deepEqual(config.platforms.tiktok.margins, {top: 100, bottom: 150, left: 10, right: 10});
  assert.deepEqual(config.platforms.tiktok.bottomByTier, {short: 150, medium: 150, long: 150});

  // 不传 coreMargins 时，服务端派生出来的四边就是同一组值（预览回填的真值）。
  const resolution = resolveSafeArea(config, {platform: 'tiktok', description: 'x'.repeat(120)});
  assert.equal(resolution.coreMarginsApplied, false);
  assert.deepEqual(resolution.margins, {top: 100, bottom: 150, left: 10, right: 10});
  assert.equal(resolution.coreRect.x0, 10);
  assert.equal(resolution.coreRect.y0, 100);
  assert.equal(resolution.coreRect.y1, 1920 - 150);

  // 「4 / 地图取景」：主体右移 0px、取景远近 100%，滑块 / 读数 / JS 兜底 / 服务端四处一致。
  assert.ok(/id="subjectOffsetX"[\s\S]{0,160}value="0"/.test(html));
  assert.ok(/id="subjectOffsetXValue"[^>]*>0px</.test(html));
  assert.ok(/Number\.isFinite\(offsetPx\)\s*\?\s*offsetPx\s*:\s*0/.test(html));
  assert.ok(/const SUBJECT_CENTER_OFFSET_X = 0;/.test(viewportSource));
  assert.equal(resolveViewport(geojson, EAST, {}, MAP_STAGE).subjectOffsetX, 0);

  assert.ok(/id="zoomDistance"[\s\S]{0,160}value="100"/.test(html));
  assert.ok(/id="zoomDistanceValue"[^>]*>100%</.test(html));
  assert.ok(/Number\.isFinite\(zoomPercent\)\s*\?\s*zoomPercent\s*:\s*100/.test(html));
  assert.ok(/zoomDistance:\s*1,/.test(viewportSource));
  assert.equal(resolveViewport(geojson, EAST, {}, MAP_STAGE).zoomDistance, 1);
});

/* -------------------------------------------------------------------------- *
 * 配色：预览与成片同一份 10 档多色色阶
 *
 * 2026-12-04 起由「5 档单一橙色」换成「10 档不同色相」，10 个排名府各一档。
 * 第 1、2 名是用户指定的强调橙 #F56127 / #F5A927（亮橙，比中段的紫/蓝档亮），
 * 第 3~10 名仍严格由深到浅。整条序列不再逐档递减是有意为之，测试如实断言。
 * -------------------------------------------------------------------------- */

test('配色：预览页的 RANK_FILL 与 theme.rankFill 逐项相同', () => {
  const html = fs.readFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public/index.html'),
    'utf8',
  );
  const match = /const RANK_FILL = \[([^\]]+)\]/.exec(html);
  assert.ok(match, '预览页应保留 RANK_FILL 色阶常量（预览与成片必须同源）');
  const preview = match[1]
    .split(',')
    .map((value) => value.trim().replace(/["']/g, '').toUpperCase())
    .filter(Boolean);
  assert.equal(preview.length, 10, '10 个排名府各一档');
  assert.deepEqual(preview, theme.rankFill.map((value) => value.toUpperCase()));
  // 兜底色也要同源：预览页 rankFill() 在名次非法时直接写死了一个色值。
  const fallback = /if \(!Number\.isFinite\(rank\)\) return "(#[0-9A-Fa-f]{6})"/.exec(html);
  assert.ok(fallback, '预览页 rankFill() 要有兜底色');
  assert.equal(fallback[1].toUpperCase(), theme.rankFallbackFill.toUpperCase(),
    '预览页兜底色与 theme.rankFallbackFill 同源');
});

test('配色：10 档色相互不相同，冠亚军为强调橙，第 3~10 名越靠前越深', () => {
  const parts = (hex) => {
    const value = Number.parseInt(hex.slice(1), 16);
    return {r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255};
  };
  const luminance = (hex) => {
    const {r, g, b} = parts(hex);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const hue = (hex) => {
    const {r, g, b} = parts(hex);
    const rn = r / 255, gn = g / 255, bn = b / 255;
    const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn), d = max - min;
    if (d === 0) return -1;
    let h;
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    return Math.round(h < 0 ? h + 360 : h);
  };

  assert.equal(theme.rankFill.length, 10, '色阶必须正好 10 档');
  assert.equal(new Set(theme.rankFill.map((v) => v.toUpperCase())).size, 10,
    '10 档色值不能重复');
  assert.equal(new Set(theme.rankFill.map(hue)).size, 10,
    '10 档必须是 10 种不同色相');
  // 用户拍板的冠亚军色，以及超长排名的兜底色。
  assert.equal(theme.rankFill[0].toUpperCase(), '#F56127', '第 1 名橙红');
  assert.equal(theme.rankFill[1].toUpperCase(), '#F5A927', '第 2 名橙黄');
  assert.equal(theme.rankFallbackFill.toUpperCase(),
    theme.rankFill[9].toUpperCase(), '兜底色 = 最浅的第 10 名');
  // 第 3~10 名（数组 index 2..9）严格由深到浅。
  for (let i = 3; i < theme.rankFill.length; i += 1) {
    assert.ok(
      luminance(theme.rankFill[i]) > luminance(theme.rankFill[i - 1]),
      `第 ${i + 1} 名 (${theme.rankFill[i]}) 应比第 ${i} 名 (${theme.rankFill[i - 1]}) 更浅`,
    );
  }
  // 冠亚军是亮橙强调色：第 1 名比第 2 名深、第 10 名全场最浅；
  // 但两者都比中段的紫/蓝档亮，所以**不**要求整条序列逐档递减。
  assert.ok(luminance(theme.rankFill[0]) < luminance(theme.rankFill[1]),
    '第 1 名应比第 2 名深');
  assert.ok(luminance(theme.rankFill[9]) > luminance(theme.rankFill[8]),
    '第 10 名最浅');
});

/* -------------------------------------------------------------------------- *
 * 排版与文案：预览与成片共用一份标尺，第一行是两位编号。
 * -------------------------------------------------------------------------- */

test('排版：府名行的中心由基线反推，与字号标尺同源', () => {
  assert.ok(
    Math.abs(
      LABEL_NAME_CENTER_Y -
        (LABEL_BASELINE.name - LABEL_FONT_SIZE.name * LABEL_CENTRE_RATIO),
    ) < 1e-9,
    '府名中心必须由 LABEL_BASELINE.name 反推，不能手填',
  );
  // 行的先后与块高：基线递增，块能容下三行。
  assert.ok(LABEL_BASELINE.rank < LABEL_BASELINE.name);
  assert.ok(LABEL_BASELINE.name < LABEL_BASELINE.value);
  assert.ok(
    LABEL_BASELINE.value + LABEL_FONT_SIZE.value * 0.3 <= LABEL_BOX.height,
    '文字块高度要容得下数值行的下伸笔画',
  );
});

test('文案：显示侧去掉 NO 前缀只留两位编号，播报侧仍是 Rank N:', () => {
  const mapSource = fs.readFileSync(
    path.join(root, 'src', 'video', 'components', 'ThailandMap.tsx'),
    'utf8',
  );
  const serverSource = fs.readFileSync(path.join(root, 'scripts', 'web-server.mjs'), 'utf8');
  const labelSource = fs.readFileSync(
    path.join(root, 'src', 'video', 'layout', 'labelPlacement.ts'), 'utf8',
  );
  const narrationSource = fs.readFileSync(
    path.join(root, 'src', 'timeline', 'narration.ts'), 'utf8',
  );
  for (const [name, source] of [
    ['ThailandMap', mapSource],
    ['web-server', serverSource],
    ['labelPlacement', labelSource],
  ]) {
    assert.ok(
      !/NO\./.test(source),
      `${name} 显示文案不应再带英文 NO 与点号前缀`,
    );
    assert.ok(
      !/["'`]RANK /.test(source),
      `${name} 里不应再有写死的 "RANK " 文本`,
    );
  }
  // 共享函数给出两位数字：3 → '03'、10 → '10'，三处显示同源。
  assert.equal(formatRankLabel(3), '03');
  assert.equal(formatRankLabel(10), '10');
  assert.equal(
    buildLabelText({rank: 3, value: 1}, {value: true, unit: false}).rank,
    '03',
  );
  // 播报链路是独立文案，仍是原来的 `Rank N:`，且完全没有显示侧的编号前缀。
  // narration.test.mjs 另有运行时断言（'Rank 3: ร้อยเอ็ด, 5,600'）兜底。
  assert.ok(narrationSource.includes('Rank ${ranking.rank}: '));
  assert.ok(!/NO\./.test(narrationSource));
  // 字号不许在组件里手写：只能引用共享标尺。
  assert.ok(
    !/fontSize="\d+"/.test(mapSource),
    'ThailandMap 的字号必须来自 LABEL_FONT_SIZE，不能写死数字',
  );
});

test('预览图：排名读数由服务端下发的矩形 + 标尺绘制，不是另算一份', () => {
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const serverSource = fs.readFileSync(path.join(root, 'scripts', 'web-server.mjs'), 'utf8');

  // 服务端把 labels / labelStyle 一起回给预览页。
  assert.ok(/labels:\s*rankingLabelsPayload\(/.test(serverSource), '预览响应应带 labels');
  assert.ok(/labelStyle:\s*labelStyle\(labelScale\)/.test(serverSource), '预览响应应带 labelStyle');
  assert.ok(
    /placeRankingLabels\(/.test(serverSource) &&
      /auditSafeArea[\s\S]{0,600}placeRankingLabels\(viewport, labelOffsets\)/.test(
        serverSource,
      ),
    '审计与预览必须共用同一份落位实现',
  );

  // 预览页照矩形画三行，带白描边，插入到府形状之后。
  assert.ok(/const labelSvg = \(items, style\)/.test(html), '预览页应有 labelSvg 绘制函数');
  assert.ok(/labelSvg\(labels, labelStyle\)/.test(html), '预览页应把 labels 画进地图');
  assert.ok(/paint-order="stroke"/.test(html), '预览读数需要白色描边（halo）');
  assert.ok(
    /letter-spacing/.test(html) && /text-anchor="middle"/.test(html),
    '预览读数要与成片一样居中、带字距',
  );
});

/* -------------------------------------------------------------------------- *
 * 单位：网页逐行填写 → 预览与成片同口径拼在数值后面
 * -------------------------------------------------------------------------- */

test('单位：每行自定义，UI / 预览 / 成片 / 校验四处同源', () => {
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const serverSource = fs.readFileSync(path.join(root, 'scripts', 'web-server.mjs'), 'utf8');
  const mapSource = fs.readFileSync(
    path.join(root, 'src', 'video', 'components', 'ThailandMap.tsx'),
    'utf8',
  );
  const schemaSource = fs.readFileSync(path.join(root, 'src', 'data', 'schema.ts'), 'utf8');
  const typesSource = fs.readFileSync(path.join(root, 'src', 'types.ts'), 'utf8');

  // 网页：多一列「单位」，每行输入写回 ranking.unit；两个请求都原样上送 data。
  assert.ok(/<th>单位<\/th>/.test(html), '排名数据表应有「单位」列');
  assert.ok(/ranking\.unit = event\.target\.value/.test(html), '单位输入要写回该行数据');
  assert.ok(/rankings: data,/.test(html), '预览与生成请求都要上送含 unit 的 rankings');
  assert.ok(/unit: ""/.test(html), '新增的空行也要带单位字段');

  // 服务端：行级优先、项目级兜底，且不再把项目级单位写死成空串。
  assert.ok(/row\.unit \?\? unit/.test(serverSource), '预览文案要用行级单位优先');
  assert.ok(
    /unit: String\(body\.unit \?\? ""\)/.test(serverSource),
    '生成 props 要透传项目级单位兜底',
  );

  // 渲染端：与预览共用 `buildLabelText`（行级单位优先、项目级兜底），
  // 不再自己拼一份，避免显示列的数值/单位开关两边口径分叉。
  assert.ok(
    /buildLabelText\(datum, project\.displayColumns, project\.unit\)/.test(mapSource),
    '成片读数要用共享的拼接口径（行级单位优先）',
  );
  assert.ok(/lineText/.test(mapSource), '数值与单位应拼成一行文本');

  // zod 默认 strip 未声明字段：类型与 schema 不声明，导入 JSON 时单位会丢。
  assert.ok(/unit\?: string/.test(typesSource), 'RankingDatum 要声明行级单位');
  assert.ok(/unit: z\.string\(\)\.optional\(\)/.test(schemaSource), 'rankingSchema 要保留行级单位');
});

/* -------------------------------------------------------------------------- *
 * 手动微调：预览拖拽 → 生成生效，拖飞了回原位
 * -------------------------------------------------------------------------- */

test('微调：偏移叠加在自动落位上，且记录下叠加量', () => {
  const resolution = resolveSafeArea(config, {platform: 'tiktok', description: 'x'.repeat(20)});
  const province = provinceAt(632, 955, 83, 56);
  const auto = placeLabel(labelInput(resolution, province));
  const moved = applyLabelOffset(auto, {dx: 40, dy: -25});

  assert.deepEqual(moved.panelRect, {
    x0: auto.panelRect.x0 + 40,
    y0: auto.panelRect.y0 - 25,
    x1: auto.panelRect.x1 + 40,
    y1: auto.panelRect.y1 - 25,
  });
  assert.deepEqual(moved.manualOffset, {dx: 40, dy: -25});
  assert.deepEqual(auto.manualOffset, undefined, '自动落位不能被就地改写');
});

test('微调：拖过界（单轴超上限）直接回落自动落位', () => {
  const resolution = resolveSafeArea(config, {platform: 'tiktok', description: 'x'.repeat(20)});
  const province = provinceAt(632, 955, 83, 56);
  const auto = placeLabel(labelInput(resolution, province));

  // 恰好等于上限：可用。
  assert.deepEqual(normalizeLabelOffset({dx: MAX_MANUAL_OFFSET_PX, dy: 0}), {
    dx: MAX_MANUAL_OFFSET_PX,
    dy: 0,
  });
  // 超一点就判否 —— 这就是「拖飞了」的判定线。
  assert.equal(normalizeLabelOffset({dx: MAX_MANUAL_OFFSET_PX + 1, dy: 0}), null);
  assert.equal(normalizeLabelOffset({dx: 0, dy: -MAX_MANUAL_OFFSET_PX - 40}), null);
  assert.equal(normalizeLabelOffset({dx: Number.NaN, dy: 0}), null);
  assert.equal(normalizeLabelOffset(null), null);

  // 无效偏移交给 applyLabelOffset 时，位置与自动落位逐像素相同。
  for (const bad of [
    {dx: MAX_MANUAL_OFFSET_PX + 1, dy: 0},
    {dx: 0, dy: 9999},
    {dx: null, dy: 10},
    {dx: '20', dy: 10},
  ]) {
    assert.deepEqual(
      applyLabelOffset(auto, bad).panelRect,
      auto.panelRect,
      `无效偏移 ${JSON.stringify(bad)} 不该改变落位`,
    );
  }
});

test('微调：偏移表规整——键大写、去零位移、丢掉越界项', () => {
  const map = normalizeLabelOffsetMap({
    'th-10': {dx: 12.4, dy: -3.6},
    'TH-20': {dx: 0, dy: 0},
    'TH-21': {dx: MAX_MANUAL_OFFSET_PX + 10, dy: 0},
    '': {dx: 5, dy: 5},
    'TH-50': 'nope',
  });
  assert.deepEqual(map, {'TH-10': {dx: 12, dy: -4}});
  assert.deepEqual(normalizeLabelOffsetMap(undefined), {});
  assert.deepEqual(normalizeLabelOffsetMap(null), {});
});

test('微调：渲染端与服务端用同一套偏移规则（不各写一份）', () => {
  const mapSource = fs.readFileSync(
    path.join(root, 'src', 'video', 'components', 'ThailandMap.tsx'),
    'utf8',
  );
  const serverSource = fs.readFileSync(path.join(root, 'scripts', 'web-server.mjs'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');

  // 渲染端：normalizeLabelOffsetMap 规整 + applyLabelOffset 叠加，两者都来自共享模块。
  assert.ok(/normalizeLabelOffsetMap\(project\.labelOffsets\)/.test(mapSource));
  assert.ok(/applyLabelOffset\(/.test(mapSource));

  // 服务端：同一套函数，预览与生成都带上偏移。
  assert.ok(/applyLabelOffset\(auto, offsets\[key\]\)/.test(serverSource));
  assert.ok(/labelOffsets:\s*labelPlacementModule[\s\S]{0,120}normalizeLabelOffsetMap/.test(serverSource));
  assert.ok(/maxOffset:/.test(serverSource), '拖拽上限随 labelStyle 下发，网页不自己写死');

  // 预览页：拖拽 + 一键复位 + 两个请求都带偏移。
  assert.ok(/addEventListener\("pointerdown"/.test(html), '预览图应支持拖拽');
  assert.ok(/dataset\.province/.test(html), '读数分组要带 provinceId 才能记偏移');
  assert.ok(/resetLabelOffsets/.test(html), '应有「恢复自动落位」按钮');
  assert.ok(/localStorage\.setItem\(LABEL_OFFSET_KEY/.test(html), '偏移应跨刷新保留');
  assert.equal(
    (html.match(/labelOffsets,\s*\n?\s*\}\)/g) || []).length >= 1,
    true,
    '预览请求应上送 labelOffsets',
  );
  assert.ok(/labelOffsets,\s*\n\s*rankings: data,/.test(html), '生成请求应上送 labelOffsets');
});

/* -------------------------------------------------------------------------- *
 * 读数生命周期：解说期间在府上，说完就淡出，全部念完再一起回来。
 * -------------------------------------------------------------------------- */

test('生命周期：读数只在 [revealAt, hideAt) 显示，全部念完从 allAt 一起回来', () => {
  const mapSource = fs.readFileSync(
    path.join(root, 'src', 'video', 'components', 'ThailandMap.tsx'),
    'utf8',
  );
  const videoSource = fs.readFileSync(
    path.join(root, 'src', 'video', 'ThailandRankingVideo.tsx'),
    'utf8',
  );

  // 渲染端：hideAt 窗口 + allAt 终场一起入场，落位仍来自 rank 排序的统一地图。
  assert.ok(/readouts\.map\(\(\{datum, revealAt, hideAt\}\)/.test(mapSource), '读数要按 revealAt→hideAt 窗口渲染');
  assert.ok(/inFinale = frame >= allAt/.test(mapSource), '终场一起入场由 allAt 触发');
  // 终场入场点是「最后一句结束 + 静默一拍」，不是最后一句结束的同一帧：留出
  // 停顿，读数才不会「啪一下没了又啪一下回来」。
  assert.ok(
    /allAt=\{timeline\.finaleAt\}/.test(videoSource),
    'allAt 应取 timeline.finaleAt（最后一段结束 + FINALE_PAUSE_SECONDS）',
  );
  assert.ok(/hideAt: segment\.end/.test(videoSource), 'hideAt = 该府解说段结束帧');
  // readouts 不过滤当前帧：位置在整份排名上算，读数提前出现时不会跳位。
  assert.ok(!/segment\.revealAt > frame\) continue;\s*\n\s*const key/.test(videoSource));
  // 填充色与读数显隐分家：点亮集合只看 revealAt。
  assert.ok(/litIdSet/.test(mapSource), '府的点亮状态与读数显隐应分开计算');

  // 服务端算成片长度时必须把这段空拍加进去，否则 audion 与合成时长不同步。
  const serverSource = fs.readFileSync(path.join(root, 'scripts', 'web-server.mjs'), 'utf8');
  assert.ok(
    /timelineModule\?\.FINALE_PAUSE_SECONDS/.test(serverSource),
    '服务端应复用时间轴的 FINALE_PAUSE_SECONDS',
  );
  assert.ok(
    /totalDuration\s*\+\s*\(closing\s*\?\s*closingHoldSeconds\s*:\s*finalePauseSeconds\s*\+\s*finalHoldSeconds\)/.test(
      serverSource,
    ),
    'videoDuration = 旁白 + 空拍 + 片尾停留，空拍不能吃掉读数时间',
  );
});

/* -------------------------------------------------------------------------- *
 * 显示列（1 / 排名数据 · 工具条）：四个开关 → 动态行序列
 * -------------------------------------------------------------------------- */

test('显示列：默认三列 = 历史三行版面（基线 / 字号 / 块高全不变）', () => {
  const layout = resolveLabelLayout(null);
  assert.deepEqual(layout.lines.map((line) => line.key), ['rank', 'provinceTh', 'value']);
  assert.deepEqual(
    layout.lines.map((line) => line.baseline),
    [LABEL_BASELINE.rank, LABEL_BASELINE.name, LABEL_BASELINE.value],
  );
  assert.deepEqual(
    layout.lines.map((line) => line.fontSize),
    [LABEL_FONT_SIZE.rank, LABEL_FONT_SIZE.name, LABEL_FONT_SIZE.value],
  );
  assert.equal(layout.box.width, LABEL_BOX.width);
  assert.equal(layout.box.height, LABEL_BOX.height);
  assert.deepEqual(DEFAULT_DISPLAY_COLUMNS, {
    provinceTh: true, provinceEn: false, value: true, unit: true,
  });
});

test('显示列：全勾 = 四行，顺序 两位编号 / 英文名 / 泰文名 / 数值+单位', () => {
  const layout = resolveLabelLayout({
    provinceTh: true, provinceEn: true, value: true, unit: true,
  });
  assert.deepEqual(
    layout.lines.map((line) => line.key),
    ['rank', 'provinceEn', 'provinceTh', 'value'],
  );
  assert.deepEqual(
    layout.lines.map((line) => line.baseline),
    [26, 57, 84, 111],
  );
  assert.equal(layout.lines[1].fontSize, LABEL_FONT_SIZE.english);
  assert.equal(
    layout.box.height,
    LABEL_BOX.height + (LABEL_BASELINE.value - LABEL_BASELINE.name),
  );
});

test('显示列：取消的列不占空行，剩下的行紧凑上移', () => {
  const onlyTh = resolveLabelLayout({
    provinceTh: true, provinceEn: false, value: false, unit: false,
  });
  assert.deepEqual(onlyTh.lines.map((line) => line.key), ['rank', 'provinceTh']);
  assert.deepEqual(onlyTh.lines.map((line) => line.baseline), [26, 57]);
  assert.equal(onlyTh.box.height, LABEL_BOX.height - 27);

  const onlyEn = resolveLabelLayout({
    provinceTh: false, provinceEn: true, value: false, unit: false,
  });
  assert.deepEqual(onlyEn.lines.map((line) => line.key), ['rank', 'provinceEn']);
  assert.equal(onlyEn.lines[1].fontSize, LABEL_FONT_SIZE.english);

  // 数值 / 单位任一勾选就保留第四行，都不勾则整行消失。
  assert.deepEqual(
    resolveLabelLayout({provinceTh: false, provinceEn: false, value: false, unit: true})
      .lines.map((line) => line.key),
    ['rank', 'value'],
  );
  assert.deepEqual(
    resolveLabelLayout({provinceTh: false, provinceEn: false, value: false, unit: false})
      .lines.map((line) => line.key),
    ['rank'],
  );
});

test('显示列：数值 / 单位独立生效，第四行按勾选拼接', () => {
  const row = {
    rank: 3,
    provinceEn: 'Bangkok',
    provinceTh: 'กรุงเทพมหานคร',
    value: 1234,
    unit: 'ล้านบาท',
  };
  const valueOf = (columns) => buildLabelText(row, columns, '项目单位').value;
  assert.equal(valueOf({value: true, unit: true}), '1,234 ล้านบาท');
  assert.equal(valueOf({value: true, unit: false}), '1,234');
  assert.equal(valueOf({value: false, unit: true}), 'ล้านบาท');
  assert.equal(valueOf({value: false, unit: false}), '');
  // 行级字段缺失才回退项目级；显式留空字符串 = 这一行不要单位（历史口径）。
  const withoutRowUnit = {...row};
  delete withoutRowUnit.unit;
  assert.equal(
    buildLabelText(withoutRowUnit, {value: true, unit: true}, '项目单位').value,
    '1,234 项目单位',
  );
  assert.equal(
    buildLabelText({...row, unit: ''}, {value: true, unit: true}, '项目单位').value,
    '1,234',
  );
  const text = buildLabelText(row, {value: true, unit: true}, '项目单位');
  assert.equal(text.rank, '03');
  assert.equal(text.provinceEn, 'Bangkok');
  assert.equal(text.provinceTh, 'กรุงเทพมหานคร');
});

test('显示列：缺省 / 非法字段一律回落默认，不会把行弄丢', () => {
  assert.deepEqual(normalizeDisplayColumns(undefined), DEFAULT_DISPLAY_COLUMNS);
  assert.deepEqual(normalizeDisplayColumns(null), DEFAULT_DISPLAY_COLUMNS);
  assert.deepEqual(normalizeDisplayColumns({provinceEn: 'yes', value: 0}), DEFAULT_DISPLAY_COLUMNS);
  assert.deepEqual(normalizeDisplayColumns({provinceEn: true}), {
    provinceTh: true, provinceEn: true, value: true, unit: true,
  });
});

test('显示列：默认落位与历史逐像素一致（默认成片不变）', () => {
  const resolution = resolveSafeArea(config, {platform: 'tiktok', description: 'x'.repeat(20)});
  const province = provinceAt(632, 955, 83, 56);
  const input = labelInput(resolution, province);
  const before = placeLabel(input);
  const after = placeLabel({...input, box: resolveLabelLayout(null).box});
  assert.deepEqual(after.panelRect, before.panelRect);
  assert.deepEqual(after.anchor, before.anchor);
});

test('显示列：UI / 预览 / 成片 / timeline 四处同源', () => {
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const serverSource = fs.readFileSync(path.join(root, 'scripts', 'web-server.mjs'), 'utf8');
  const mapSource = fs.readFileSync(
    path.join(root, 'src', 'video', 'components', 'ThailandMap.tsx'),
    'utf8',
  );
  const typesSource = fs.readFileSync(path.join(root, 'src', 'types.ts'), 'utf8');

  // 网页：四个复选框 + 本地持久化。
  assert.ok(/id="displayColumnToggle"/.test(html), '工具条要有显示列下拉');
  for (const key of ['provinceTh', 'provinceEn', 'value', 'unit']) {
    assert.ok(new RegExp(`data-display-column="${key}"`).test(html), `缺少 ${key} 复选框`);
  }
  assert.ok(/DISPLAY_COLUMNS_KEY/.test(html), '勾选状态要跨刷新保留');
  assert.equal(
    (html.match(/displayColumns: displayColumnsState\(\)/g) || []).length,
    2,
    '预览与生成两个请求都要上送显示列',
  );
  assert.ok(/text\.lines/.test(html), '预览要按服务端下发的动态行绘制');

  // 渲染端：按共享 layout（显示列 + 字号倍率）出行，文字块高度交给 placeLabel。
  assert.ok(
    /resolveLabelLayout\(project\.displayColumns, project\.labelScale\)/.test(mapSource),
    '渲染端要把读数字号倍率传给共享排版模块',
  );
  // 2026-12-07：片尾「不显示数值」开关上线后，渲染端不再直接
  // `labelLayout.lines.map`，而是先用共享的 `visibleLabelLines` 按帧过滤
  // （只在片尾 + 开关打开时隐去 value 行），再 `.map` 画文字。行序列仍来自
  // 同一份 labelLayout，落位同源的语义不变，断言改锁这条真实接线。
  assert.ok(
    /visibleLabelLines\(labelLayout\.lines, inFinale, hideFinaleValues\)\.map/.test(mapSource),
    '渲染端要按共享 labelLayout.lines 经片尾行过滤后画文字',
  );
  assert.ok(/box: labelLayout\.box/.test(mapSource));

  // 服务端：规整、写进 render props 与 timeline.json，预览/审计共用同一 box。
  assert.ok(/normalizeDisplayColumns\(body\.displayColumns\)/.test(serverSource));
  assert.ok(/\.\.\.\(displayColumns \? \{ displayColumns \} : \{\}\)/.test(serverSource));
  assert.ok(/displayColumns: displayColumns \?\? null/.test(serverSource));
  assert.ok(/box: viewport\.labelBox \?\? undefined/.test(serverSource));
  assert.ok(/displayColumns\?:/.test(typesSource));
});

/* -------------------------------------------------------------------------- *
 * 显示列：对齐锚点 = 目标行中心（「数据不在排名府中间」回归）
 *
 * 铁律回到加显示列之前的老逻辑：**名字那一行的视觉中心 = 府中心**；名字一个
 * 都没勾时顺位用数值行，只剩编号时落在编号行。锚点按当前实际显示的行动态取，
 * 绝不能用「文字块的几何中心」—— 行紧凑上移后块中心落在行间空白，只勾数值
 * (2 行/65px) 时数值行反而偏下约 16px，看起来就是数据不在府中间。
 * -------------------------------------------------------------------------- */

/** 一行文字的视觉中心（相对块顶）：基线 − 字号 × 0.35，与 LABEL_NAME_CENTER_Y 同口径。 */
const lineCentreY = (line) => line.baseline - line.fontSize * LABEL_CENTRE_RATIO;

/** 对齐目标行：名字行（英文/泰文，多行取整体）→ 数值行 → 编号行。 */
const anchorLinesOf = (layout) => {
  const names = layout.lines.filter(
    (l) => l.key === 'provinceTh' || l.key === 'provinceEn',
  );
  if (names.length) return names;
  const values = layout.lines.filter((l) => l.key === 'value');
  if (values.length) return values;
  return layout.lines.filter((l) => l.key === 'rank');
};
const expectedAnchorY = (layout) => {
  const cs = anchorLinesOf(layout).map(lineCentreY);
  return (Math.min(...cs) + Math.max(...cs)) / 2;
};

test('显示列：任意组合下都是在「目标行中心」压府中心（不是块几何中心）', () => {
  const resolution = resolveSafeArea(config, {platform: 'tiktok', description: 'x'.repeat(20)});
  const province = provinceAt(540, 1000, 300, 320);
  const centreY = 1000;
  // 写死期望值，防止测试与实现「共谋」：
  //   默认三行         名字=泰文(基线57/字号27) → 57−9.45 = 47.55
  //   只勾数值 2行     无名字→数值(基线57/字号20) → 57−7 = 50
  //   只英文名 2行     名字=英文(基线57/字号20) → 50
  //   全不勾 1行       无名字无数值→编号(基线26/字号18) → 26−6.3 = 19.7
  //   全勾 4行         名字=英文(50)+泰文(84−9.45=74.55) → (50+74.55)/2 = 62.275
  const cases = [
    ['默认三行', null, 3, LABEL_BOX.height, 47.55],
    ['只勾数值(2行)', {provinceTh: false, provinceEn: false, value: true, unit: false}, 2, 65, 50],
    ['只英文名(2行)', {provinceTh: false, provinceEn: true, value: false, unit: false}, 2, 65, 50],
    ['只泰文名(2行)', {provinceTh: true, provinceEn: false, value: false, unit: false}, 2, 65, 47.55],
    ['只单位(2行)', {provinceTh: false, provinceEn: false, value: false, unit: true}, 2, 65, 50],
    ['全不勾(1行)', {provinceTh: false, provinceEn: false, value: false, unit: false}, 1, 38, 19.7],
    ['全勾(4行)', {provinceTh: true, provinceEn: true, value: true, unit: true}, 4, 119, 62.275],
  ];
  for (const [tag, columns, lineCount, height, anchor] of cases) {
    const layout = resolveLabelLayout(columns);
    assert.equal(layout.lines.length, lineCount, tag);
    assert.equal(layout.box.height, height, tag);
    assert.ok(Math.abs(layout.anchorY - anchor) < 1e-9,
      `${tag}: anchorY ${layout.anchorY} 应为目标行中心 ${anchor}`);
    assert.ok(Math.abs(layout.anchorY - expectedAnchorY(layout)) < 1e-9,
      `${tag}: anchorY 必须等于目标行整体中心`);
    // 块中心**不再**被强制压在府中心：紧凑排版下它本就该落在行间空白。
    // 真正压府中心的是目标行中心 = 块顶 + anchorY。
    const placed = placeLabel({
      ...labelInput(resolution, province),
      box: layout.box,
      anchorY: layout.anchorY,
    });
    const targetCentreY = placed.panelRect.y0 + layout.anchorY;
    assert.ok(Math.abs(targetCentreY - centreY) < 2,
      `${tag}: 目标行中心 ${targetCentreY} 应压在府中心 ${centreY}`);
  }
  // 默认三行的锚点恰好回到历史值 —— 默认成片逐像素不变。
  assert.equal(resolveLabelLayout(null).anchorY, LABEL_NAME_CENTER_Y);
});

test('显示列：只勾数值时「数值行」压府中心（几何中心方案会偏下 16px）', () => {
  const resolution = resolveSafeArea(config, {platform: 'tiktok', description: 'x'.repeat(20)});
  const input = labelInput(resolution, provinceAt(540, 1000, 300, 320));
  // 用户 thai-rank.props.json 的实际配置：泰文名/英文名/单位都不勾，只留数值。
  const columns = {provinceTh: false, provinceEn: false, value: true, unit: false};
  const layout = resolveLabelLayout(columns);
  const valueCentre = lineCentreY(layout.lines.find((l) => l.key === 'value'));
  assert.equal(layout.anchorY, valueCentre, '无名字时锚点就是数值行中心');

  const fixed = placeLabel({...input, box: layout.box, anchorY: layout.anchorY});
  assert.ok(Math.abs(fixed.panelRect.y0 + valueCentre - 1000) < 2,
    '数值行中心压在府中心');

  // 反证：上一版「块几何中心」锚点 47.55+(65−92)/2 = 34.05 会让数值行明显偏下。
  const geometricAnchor = LABEL_NAME_CENTER_Y + (layout.box.height - LABEL_BOX.height) / 2;
  const wrong = placeLabel({...input, box: layout.box, anchorY: geometricAnchor});
  assert.ok(wrong.panelRect.y0 + valueCentre - 1000 > 14,
    '块几何中心方案下数值行偏下约 16px（正是用户看到的不居中）');
  // 只动纵向：水平位置、块宽高都不变。
  assert.equal(fixed.panelRect.x0, wrong.panelRect.x0);
  assert.equal(fixed.panelRect.y1 - fixed.panelRect.y0, layout.box.height);
});

test('显示列：anchorY 在成片 / 预览 / 安全区审计三处同源', () => {
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const serverSource = fs.readFileSync(path.join(root, 'scripts', 'web-server.mjs'), 'utf8');
  const mapSource = fs.readFileSync(
    path.join(root, 'src', 'video', 'components', 'ThailandMap.tsx'),
    'utf8',
  );
  const placementSource = fs.readFileSync(
    path.join(root, 'src', 'video', 'layout', 'labelPlacement.ts'),
    'utf8',
  );
  assert.ok(/anchorY: labelLayout\.anchorY/.test(mapSource), '成片落位要带自适应锚点');
  assert.ok(
    /anchorY: viewport\.labelAnchorY \?\? undefined/.test(serverSource),
    '服务端 placeLabel 要读 viewport 上的锚点',
  );
  assert.equal(
    (serverSource.match(/labelAnchorY: (?:layout|labelLayout)\.anchorY/g) || []).length,
    3,
    '预览 / 生成 / rankingLabelsPayload 三处 viewport 都要附上锚点',
  );
  assert.ok(/anchorY\?: number/.test(placementSource));
  // 预览不需要另算锚点：它直接按服务端下发的 rect.y0 画，天然同源。
  assert.ok(/rect\.y0 \+ line\.dy/.test(html));
  // 实现口径：按行序列取目标行中心，不再用「块高联动」的几何中心公式。
  assert.ok(/resolveAnchorY\(lines\)/.test(placementSource), '锚点由 resolveAnchorY 按行取');
  assert.ok(/lineCentreY/.test(placementSource), '要有行视觉中心公式');
  assert.ok(!/LABEL_NAME_CENTER_Y \+ \(box\.height/.test(placementSource),
    '旧的块几何中心公式必须移除');
});

/* -------------------------------------------------------------------------- *
 * 避让不得把读数顶出排名府（2026-12-03）
 *
 * 名次靠后的府前面已有一堆常驻读数，避让会在「上下各一个块高」内找不重叠
 * 的位置。旧逻辑只比较重叠面积 / 位移，完全可能选一个「无重叠但已跑到府
 * 外」的候选 —— 实测第 10 名 TH-33 在「只勾数值」时被顶到府中心上方
 * 90.7px，读数块与府只有 5% 的纵向覆盖，看起来就是「数据落在排名府外面」。
 * 现在避让候选必须让目标行中心留在该府自己的 bbox 内。
 * -------------------------------------------------------------------------- */

test('避让：目标行中心始终留在该府包围盒内，不会被顶到府外', () => {
  const resolution = resolveSafeArea(config, {
    platform: 'tiktok',
    description: 'x'.repeat(20),
  });
  // 真实第 10 名 TH-33 (ศรีสะเกษ) 的投影包围盒，府本身不大。
  const bounds = {x0: 799.03, y0: 697.55, x1: 924.31, y1: 855.43};
  const cy = (bounds.y0 + bounds.y1) / 2;
  // 前面常驻读数占位：让「往府外让」的候选变成唯一无重叠的诱饵。
  const occupied = [{x0: 750, y0: 700.8, x1: 980, y1: 900}];
  const columnSets = [
    ['只勾数值', {provinceTh: false, provinceEn: false, value: true, unit: false}],
    ['默认三行', {provinceTh: true, provinceEn: false, value: true, unit: true}],
  ];
  for (const [name, columns] of columnSets) {
    let base = null;
    for (const scale of [1, 2, 4]) {
      const layout = resolveLabelLayout(columns, scale);
      const placed = placeLabel({
        ...labelInput(resolution, bounds),
        box: layout.box,
        anchorY: layout.anchorY,
        hitBox: layout.hitBox,
        hitAnchorY: layout.hitAnchorY,
        occupied,
      });
      const targetY = placed.panel[1] + layout.anchorY;
      assert.ok(
        targetY >= bounds.y0 && targetY <= bounds.y1,
        `${name} / 倍率 ${scale}：目标行中心 ${targetY.toFixed(1)} 跑出府 bbox [${bounds.y0}, ${bounds.y1}]`,
      );
      // 参考块与真实块算出的目标行中心一致 —— 倍率只改字的大小，不改落位。
      assert.ok(
        Math.abs(targetY - (placed.hitRect.y0 + layout.hitAnchorY)) < 1e-9,
        `${name} / 倍率 ${scale}：参考块与真实块的目标行中心不一致`,
      );
      if (base === null) base = targetY;
      assert.ok(
        Math.abs(targetY - base) < 1e-9,
        `${name} / 倍率 ${scale} 纵向漂移 ${targetY - base}`,
      );
    }
    // 让不开时回落到严格对齐：目标行中心就是府中心。
    assert.ok(Math.abs(base - cy) < 1e-9,
      `${name}：避让失效时应回落到「目标行中心 = 府中心」`);
  }
});

/* -------------------------------------------------------------------------- *
 * 读数字号倍率：放大字号只让文字变大，落位（府中心）不随倍率漂移
 * -------------------------------------------------------------------------- */

test('倍率：hitBox / hitAnchorY 恒按 1× 标尺，不随字号倍率变化', () => {
  const one = resolveLabelLayout(null, 1);
  assert.deepEqual(one.hitBox, LABEL_BOX);
  assert.equal(one.hitAnchorY, LABEL_NAME_CENTER_Y);
  for (const scale of [1.5, 2, 3, 4]) {
    const layout = resolveLabelLayout(null, scale);
    // 放大版仍等比放大字号 / 基线 / 块 / 锚点。
    assert.equal(layout.box.width, LABEL_BOX.width * scale);
    assert.ok(Math.abs(layout.anchorY - one.anchorY * scale) < 1e-6,
      `倍率 ${scale} 的放大锚点应为 ${one.anchorY * scale}`);
    // 落位参考部分完全不动 —— 这是「倍率一大读数就飞走」的根治点。
    assert.deepEqual(layout.hitBox, one.hitBox, `倍率 ${scale} 的参考块变了`);
    assert.equal(layout.hitAnchorY, one.hitAnchorY, `倍率 ${scale} 的参考锚点变了`);
  }
  // 显示列变化仍改变参考块高（四行比三行高），与倍率无关。
  const fourLines = resolveLabelLayout(
    {provinceTh: true, provinceEn: true, value: true, unit: true}, 2,
  );
  assert.equal(fourLines.hitBox.height, LABEL_BOX.height + 27);
  assert.equal(fourLines.box.height, (LABEL_BOX.height + 27) * 2);
});

test('倍率：边界收进 + 相邻避让同时生效时，目标行中心不随倍率漂移', () => {
  const resolution = resolveSafeArea(config, {platform: 'tiktok', description: 'x'.repeat(20)});
  // 靠右 + 靠下 + 已有相邻读数占位：三条会「推离府中心」的规则一起触发。
  const bounds = provinceAt(1040, 1650, 160, 140);
  const cy = (bounds.y0 + bounds.y1) / 2;
  const occupied = [{x0: 900, y0: 1580, x1: 1130, y1: 1672}];
  const scales = [1, 1.5, 2, 3, 4];
  let base = null;
  let baseConflict = null;
  for (const scale of scales) {
    const layout = resolveLabelLayout(null, scale);
    const placed = placeLabel({
      ...labelInput(resolution, bounds),
      box: layout.box,
      anchorY: layout.anchorY,
      hitBox: layout.hitBox,
      hitAnchorY: layout.hitAnchorY,
      occupied,
    });
    const centre = {
      x: placed.panel[0] + layout.box.width / 2,
      y: placed.panel[1] + layout.anchorY,
      shift: placed.hitRect.y0 - (cy - layout.hitAnchorY),
      conflict: placed.conflict?.code ?? null,
    };
    if (scale === 1) {
      base = centre;
      baseConflict = centre.conflict;
      // 默认倍率：参考矩形与真实文字块完全重合，历史落位逐像素不变。
      assert.deepEqual(placed.hitRect, placed.panelRect);
    }
    assert.ok(Math.abs(centre.x - base.x) < 1e-9, `倍率 ${scale} 水平漂移 ${centre.x - base.x}`);
    assert.ok(Math.abs(centre.y - base.y) < 1e-9, `倍率 ${scale} 纵向漂移 ${centre.y - base.y}`);
    assert.ok(Math.abs(centre.shift - base.shift) < 1e-9,
      `倍率 ${scale} 的避让/收进位移变了：${centre.shift} vs ${base.shift}`);
    assert.equal(centre.conflict, baseConflict,
      `倍率 ${scale} 凭空冒出越界告警`);
  }
  // 反证：不传参考矩形（旧行为）时倍率一大就会把读数推走。
  const old4 = placeLabel({
    ...labelInput(resolution, bounds),
    box: resolveLabelLayout(null, 4).box,
    anchorY: resolveLabelLayout(null, 4).anchorY,
    occupied,
  });
  const new4 = placeLabel({
    ...labelInput(resolution, bounds),
    box: resolveLabelLayout(null, 4).box,
    anchorY: resolveLabelLayout(null, 4).anchorY,
    hitBox: resolveLabelLayout(null, 4).hitBox,
    hitAnchorY: resolveLabelLayout(null, 4).hitAnchorY,
    occupied,
  });
  assert.ok(Math.abs(old4.panel[1] - new4.panel[1]) > 100,
    '旧实现在 4× 时会把读数推离上百像素，新实现必须不同');
});

test('倍率：落位参考矩形在共享模块 / 服务端 / 成片三处同源', () => {
  const serverSource = fs.readFileSync(path.join(root, 'scripts', 'web-server.mjs'), 'utf8');
  const mapSource = fs.readFileSync(
    path.join(root, 'src', 'video', 'components', 'ThailandMap.tsx'), 'utf8',
  );
  const placementSource = fs.readFileSync(
    path.join(root, 'src', 'video', 'layout', 'labelPlacement.ts'), 'utf8',
  );
  assert.ok(/hitBox\?: \{width: number; height: number\}/.test(placementSource));
  assert.ok(/hitAnchorY\?: number/.test(placementSource));
  assert.ok(/hitBox: viewport\.labelHitBox \?\? undefined/.test(serverSource));
  assert.ok(/hitBox: labelLayout\.hitBox/.test(mapSource));
  assert.equal((serverSource.match(/labelHitBox: labelLayout\.hitBox/g) || []).length, 2,
    '预览 / 生成两处 viewport 都要附上参考块');
  assert.ok(/labelHitBox: layout\.hitBox/.test(serverSource), 'rankingLabelsPayload 也要附上');
  assert.ok(/occupied\.push\(auto\.hitRect\)/.test(serverSource), '服务端占位用参考矩形');
  assert.ok(/occupied\.push\(auto\.hitRect\)/.test(mapSource), '成片占位用参考矩形');
  assert.ok(/placement\.hitRect/.test(placementSource), '手动偏移也要平移参考矩形');
  // 避让候选必须留在府上：这条纯函数约束同时作用于服务端预览与成片渲染，
  // 因为两边调的都是同一个 placeLabel。
  assert.ok(/const staysOnProvince = \(y: number\)/.test(placementSource),
    '共享落位模块要有「目标行中心留在府 bbox 内」的硬约束');
  assert.ok(
    /candidateY !== baseHitY && !staysOnProvince\(candidateY\)/.test(placementSource),
    '避让候选要过滤掉把读数顶出府的位置，严格对齐永远保留为兜底',
  );
});

test('排名数据：导出 JSON 按钮与导入格式同源，可原样往返', () => {
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const picker = html.indexOf('id="displayColumnPicker"');
  const exportBtn = html.indexOf('id="exportJson"');
  const scale = html.indexOf('id="labelScale"');
  assert.ok(picker > 0 && exportBtn > picker && scale > exportBtn,
    '导出按钮要放在「显示列」右侧、读数字号倍率之前');
  assert.ok(/JSON\.stringify\(\s*data\.map\([\s\S]{0,120}null,\s*2,/.test(html),
    '导出内容必须是 data 数组的快照（顶层数组，不是对象包裹）');
  assert.ok(/link\.download = `thailand-ranking-.*\.json`/.test(html),
    '下载文件名必须是 .json');
  assert.ok(/type: "application\/json;charset=utf-8"/.test(html), 'Blob MIME 必须是 JSON');
  // 导入端仍是「顶层数组 → data = parsed → render()」，导出文件才能被直接读回。
  assert.ok(/if \(!Array\.isArray\(parsed\)\)/.test(html));
  assert.ok(/data = parsed;\s*\n\s*render\(\);/.test(html));

  // 运行时往返：取出页面里的 jsonSafe，验证 6 列逐字段一致（含缺失值）。
  const safeMatch = /const jsonSafe = \(value\) => \{[\s\S]*?\n    \};/.exec(html);
  assert.ok(safeMatch, '导出前要有 JSON 安全化函数');
  const jsonSafe = new Function(`${safeMatch[0]}; return jsonSafe;`)();
  const rows = [
    {rank: 1, provinceId: 'TH-10', provinceEn: 'Bangkok', provinceTh: 'กรุงเทพมหานคร', value: 12500, unit: 'คน'},
    {rank: 2, provinceId: 'TH-50', provinceEn: 'Chiang Mai', provinceTh: 'เชียงใหม่', value: 9800, unit: undefined},
  ];
  const imported = JSON.parse(JSON.stringify(rows.map(jsonSafe), null, 2));
  assert.equal(imported.length, rows.length, '行数不变');
  for (const key of ['rank', 'provinceId', 'provinceEn', 'provinceTh', 'value', 'unit']) {
    assert.equal(imported[0][key], rows[0][key], `第 1 行 ${key} 往返一致`);
    assert.equal(imported[1][key], rows[1][key] ?? null, `第 2 行 ${key} 往返一致`);
  }
  assert.ok(Object.prototype.hasOwnProperty.call(imported[1], 'unit'),
    '缺失字段转成 null 后仍保留键，导入后不会少一列');
});

/* -------------------------------------------------------------------------- *
 * 视频标题三行 / 40% 白条带 / 附言三行（2026-12-01）
 * -------------------------------------------------------------------------- */

test('标题：三行样式 / 配色 / 字号常量符合拍板口径', () => {
  assert.equal(TITLE_COLORS.head, '#123B67', '头深蓝');
  assert.equal(TITLE_COLORS.core, '#123B67', '核心深蓝');
  assert.equal(TITLE_COLORS.sub, '#F28C28', '次级橙');
  assert.equal(TITLE_COLORS.postscript, '#123B67', '附言深蓝');
  assert.equal(TITLE_COLORS.band, 'rgba(255, 255, 255, 0.4)', '条带 40% 白');
  assert.deepEqual(TITLE_FONT_WEIGHTS, {head: 700, core: 700, sub: 800});
  assert.equal(TITLE_BASE_FONT.head, TITLE_UNIFORM_FONT, '头行统一字号');
  assert.equal(TITLE_BASE_FONT.core, TITLE_UNIFORM_FONT, '核心行统一字号');
  assert.equal(TITLE_BASE_FONT.sub, TITLE_UNIFORM_FONT, '次级行统一字号（不再比核心小）');
  assert.equal(TITLE_UNIFORM_FONT, 68, '统一到原来核心的字号');
  assert.equal(TITLE_CANVAS_WIDTH, 1080, '条带宽 = 整个屏幕宽');
  assert.equal(theme.readoutInk, '#123B67', '排名读数改深蓝');
  assert.equal(theme.provinceBorder, '#C7D3DB', '府界灰线调淡');
});

/* -------------------------------------------------------------------------- *
 * 标题白色条带透明度（2026-12-03，网页可调）
 * -------------------------------------------------------------------------- */

test('条带透明度：规整、默认等价与版面输出', () => {
  assert.equal(TITLE_BAND_OPACITY, 0.4, '默认仍是历史写死的 40% 白');
  assert.equal(TITLE_BAND_OPACITY_MIN, 0);
  assert.equal(TITLE_BAND_OPACITY_MAX, 1);
  // 默认值必须与旧常量逐字符一致，旧 props / 没带字段的请求才能逐像素不变。
  assert.equal(bandColorFor(TITLE_BAND_OPACITY), TITLE_COLORS.band,
    '默认 0.4 与历史 TITLE_COLORS.band 完全等价');
  assert.equal(normalizeBandOpacity(undefined), TITLE_BAND_OPACITY, '缺省回落 0.4');
  assert.equal(normalizeBandOpacity(''), TITLE_BAND_OPACITY, '空白回落 0.4');
  assert.equal(normalizeBandOpacity('abc'), TITLE_BAND_OPACITY, '非数字回落 0.4');
  assert.equal(normalizeBandOpacity(null), TITLE_BAND_OPACITY, 'null 回落 0.4');
  assert.equal(normalizeBandOpacity(NaN), TITLE_BAND_OPACITY, 'NaN 回落 0.4');
  assert.equal(normalizeBandOpacity(Infinity), TITLE_BAND_OPACITY, 'Infinity 回落 0.4');
  assert.equal(normalizeBandOpacity('0.85'), 0.85, '数字字符串（number input 的值）可用');
  assert.equal(normalizeBandOpacity(0), 0, '0 = 全透明');
  assert.equal(normalizeBandOpacity(1), 1, '1 = 全白实心');
  assert.equal(normalizeBandOpacity(-3), 0, '负值夹到 0');
  assert.equal(normalizeBandOpacity(99), 1, '超 1 夹到 1');
  assert.equal(normalizeBandOpacity(0.30000000000000004), 0.3,
    '保留两位小数，浮点噪声不写进产物');
  // resolveTitleLayout 是唯一出口：预览 / 审计 / 成片都读它的 bandColor。
  const base = resolveTitleLayout({titleLines: {core: 'TEST'}});
  assert.equal(base.bandOpacity, 0.4, '缺省版面仍用 0.4');
  assert.equal(base.bandColor, TITLE_COLORS.band, '缺省版面颜色逐像素不变');
  const light = resolveTitleLayout({titleLines: {core: 'TEST'}, bandOpacity: '0.15'});
  assert.equal(light.bandOpacity, 0.15);
  assert.equal(light.bandColor, 'rgba(255, 255, 255, 0.15)');
  const solid = resolveTitleLayout({titleLines: {core: 'TEST'}, bandOpacity: 1});
  assert.equal(solid.bandColor, 'rgba(255, 255, 255, 1)');
  // 透明度不改任何排版几何（条带高度 / 总高 / 行数），只改颜色。
  assert.equal(light.bandHeight, base.bandHeight, '调透明度不改变条带高度');
  assert.equal(light.totalHeight, base.totalHeight, '调透明度不改变总高');
  assert.deepEqual(light.lines, base.lines, '调透明度不改变三行文字');
});

test('标题：空行不占位，三行全空不画条带', () => {
  const full = resolveTitleLayout({
    titleLines: {head: 'หัว', core: 'แกน', sub: 'รอง'},
    postscript: ['数据来源', '', '2026'],
  });
  assert.deepEqual(full.lines.map((l) => l.key), ['head', 'core', 'sub']);
  assert.equal(full.postscript.length, 2, '附言空行不占位');
  assert.ok(full.bandHeight > 0);
  assert.ok(full.totalHeight > full.bandHeight, '附言在条带下方另计高度');

  const empty = resolveTitleLayout({
    titleLines: {head: '', core: '  ', sub: ''},
    postscript: ['', '', ''],
  });
  assert.equal(empty.lines.length, 0);
  assert.equal(empty.bandHeight, 0, '三行全空不画条带');
  assert.equal(empty.postscript.length, 0);
  assert.equal(empty.totalHeight, 0);
});

test('标题：只留核心 / 只留附言时行数与条带高度正确', () => {
  const onlyCore = resolveTitleLayout({titleLines: {head: '', core: 'ABC', sub: ''}});
  assert.deepEqual(onlyCore.lines.map((l) => l.key), ['core']);
  assert.equal(
    onlyCore.bandHeight,
    Math.round(TITLE_BASE_FONT.core * TITLE_LINE_HEIGHT_RATIO) + 2 * TITLE_BAND_PADDING_Y,
  );
  assert.equal(onlyCore.totalHeight, onlyCore.bandHeight, '没有附言时总高 = 条带高');

  const onlyPs = resolveTitleLayout({
    titleLines: {head: '', core: '', sub: ''},
    postscript: ['数据来源'],
  });
  assert.equal(onlyPs.bandHeight, 0);
  assert.equal(onlyPs.lines.length, 0);
  assert.equal(onlyPs.postscript.length, 1);
  assert.ok(onlyPs.totalHeight > POSTSCRIPT_GAP, '只有附言时仍占高度');
});

test('标题：与标题间隔距离可配置，默认 50 且联动总高', () => {
  // 规整：空白 / 非法 / 缺省都回落默认 50，number 与数字字符串等价。
  assert.equal(POSTSCRIPT_GAP, 50, '共享模块兜底常量 50（网页输入框已由用户调到 180）');
  assert.equal(normalizePostscriptGap(undefined), 50);
  assert.equal(normalizePostscriptGap(''), 50);
  assert.equal(normalizePostscriptGap('   '), 50);
  assert.equal(normalizePostscriptGap('abc'), 50);
  assert.equal(normalizePostscriptGap(Number.NaN), 50);
  assert.equal(normalizePostscriptGap(80), 80);
  assert.equal(normalizePostscriptGap('80'), 80);
  assert.equal(normalizePostscriptGap('42.6'), 43, '四舍五入取整');
  assert.equal(normalizePostscriptGap(-20), POSTSCRIPT_GAP_MIN, '负值夹到 0');
  assert.equal(normalizePostscriptGap(99999), POSTSCRIPT_GAP_MAX, '超大值夹到上限');

  const base = {
    titleLines: {head: '', core: 'ABC', sub: ''},
    postscript: ['数据来源'],
  };
  const d50 = resolveTitleLayout(base);
  const d120 = resolveTitleLayout({...base, postscriptGap: '120'});
  assert.equal(d50.postscriptGap, 50, '缺省用默认 50');
  assert.equal(d120.postscriptGap, 120, '请求值生效');
  assert.equal(
    d120.totalHeight - d50.totalHeight,
    70,
    '间距直接反映到整组总高（安全区审计也跟着变）',
  );
  // 附言全空时不占位，间距不影响总高。
  const noPs = resolveTitleLayout({
    titleLines: {head: '', core: 'ABC', sub: ''},
    postscript: ['', '', ''],
    postscriptGap: 300,
  });
  assert.equal(noPs.totalHeight, noPs.bandHeight, '没有附言时间距不计入总高');
});

test('标题：附言整体平移可配置，默认 5、可负、不影响总高', () => {
  assert.equal(POSTSCRIPT_OFFSET_X, 5, '共享模块兜底常量 5');
  assert.equal(normalizePostscriptOffsetX(undefined), 5);
  assert.equal(normalizePostscriptOffsetX(''), 5);
  assert.equal(normalizePostscriptOffsetX('   '), 5);
  assert.equal(normalizePostscriptOffsetX('abc'), 5);
  assert.equal(normalizePostscriptOffsetX(Number.NaN), 5);
  assert.equal(normalizePostscriptOffsetX(80), 80, '正数右移');
  assert.equal(normalizePostscriptOffsetX('-80'), -80, '负数左移：保留符号');
  assert.equal(normalizePostscriptOffsetX('12.6'), 13, '四舍五入取整');
  assert.equal(normalizePostscriptOffsetX(-99999), POSTSCRIPT_OFFSET_X_MIN, '超负夹到下限');
  assert.equal(normalizePostscriptOffsetX(99999), POSTSCRIPT_OFFSET_X_MAX, '超大夹到上限');

  const base = {
    titleLines: {head: '', core: 'ABC', sub: ''},
    postscript: ['数据来源'],
  };
  const d0 = resolveTitleLayout(base);
  const dRight = resolveTitleLayout({...base, postscriptOffsetX: '120'});
  const dLeft = resolveTitleLayout({...base, postscriptOffsetX: -120});
  assert.equal(d0.postscriptOffsetX, 5, '缺省用默认 5');
  assert.equal(dRight.postscriptOffsetX, 120, '正数生效');
  assert.equal(dLeft.postscriptOffsetX, -120, '负数生效');
  assert.equal(dRight.totalHeight, d0.totalHeight, '平移不影响整组总高');
  assert.equal(dLeft.totalHeight, d0.totalHeight, '负向平移同样不影响总高');
  assert.equal(dRight.postscriptGap, d0.postscriptGap, '平移与垂直间距互不干扰');
});

test('标题：内容过长自动缩字号，保守 em 估宽保证缩后不超屏', () => {
  const maxWidth = TITLE_CANVAS_WIDTH - 2 * TITLE_SIDE_PADDING;
  assert.equal(
    fitFontSize('ABC', TITLE_UNIFORM_FONT, maxWidth),
    TITLE_UNIFORM_FONT,
    '短文本用统一基础字号',
  );
  // 旧的「visualLength×0.6」双重折扣只有真实字宽的一半，长标题被判成放得下
  // 而不缩、最后被 overflow 裁掉 —— 「自动缩小没实现」的根因。新的单一 em
  // 估算按字符类别取偏保守上限，缩完一定装得下。
  const longText = 'A'.repeat(40);
  const long = fitFontSize(longText, TITLE_UNIFORM_FONT, maxWidth);
  assert.ok(long < TITLE_UNIFORM_FONT, '长文本要缩小');
  assert.ok(
    estimateTextEm(longText) * long <= maxWidth,
    '缩后估宽不超可用宽度（字不会被裁）',
  );
  // 估宽必须比旧的双重折扣更保守，否则长标题又会漏缩。
  assert.ok(
    estimateTextEm('A'.repeat(30)) > 30 * 0.55 * 0.6,
    'em 估算要大于旧双重折扣口径',
  );
  const huge = fitFontSize('A'.repeat(400), TITLE_UNIFORM_FONT, maxWidth);
  assert.equal(huge, TITLE_MIN_FONT, '极长文本封顶在缩字下限，靠 overflow 兜底');
  const layout = resolveTitleLayout({titleLines: {core: longText}});
  assert.ok(layout.lines[0].fontSize < TITLE_UNIFORM_FONT, '完整版面也用缩小后的字号');
  assert.ok(
    estimateTextEm(longText) * layout.lines[0].fontSize <= maxWidth,
    '完整版面缩后也不超屏',
  );
});

test('标题：每行字号可单独配置，缺省时三行仍等大', () => {
  const maxWidth = TITLE_CANVAS_WIDTH - 2 * TITLE_SIDE_PADDING;
  // 不填字号：三行都用统一基础字号 68，保持三行等大的默认观感。
  const short = resolveTitleLayout({
    titleLines: {head: 'DATA', core: 'THAILAND', sub: 'TOP 5'},
  });
  assert.deepEqual(
    short.lines.map((l) => l.fontSize),
    [TITLE_UNIFORM_FONT, TITLE_UNIFORM_FONT, TITLE_UNIFORM_FONT],
    '不填字号时三行默认等大',
  );
  assert.equal(new Set(short.lines.map((l) => l.lineHeight)).size, 1);

  // 每行单独指定：各用各的字号，不再被最长行拉平。
  const custom = resolveTitleLayout({
    titleLines: {head: 'HEAD', core: 'CORE', sub: 'TOP'},
    titleFontSizes: {head: 40, core: '90', sub: 30},
  });
  assert.deepEqual(
    custom.lines.map((l) => l.fontSize),
    [40, 90, 30],
    '三行各自用自己填的字号',
  );
  assert.deepEqual(
    custom.lines.map((l) => l.lineHeight),
    [40, 90, 30].map((fs) => Math.round(fs * TITLE_LINE_HEIGHT_RATIO)),
    '行高按各自字号算，条带高度随之变化',
  );

  // 每行独立缩字：核心行超长只缩自己，两行短文本保持 68。
  const longCore = 'A'.repeat(50);
  const mixed = resolveTitleLayout({
    titleLines: {head: 'H', core: longCore, sub: 'TOP'},
  });
  const sizes = mixed.lines.map((l) => l.fontSize);
  assert.equal(sizes[0], TITLE_UNIFORM_FONT, '短头行不被长核心行拖小');
  assert.equal(sizes[2], TITLE_UNIFORM_FONT, '短次级行不被长核心行拖小');
  assert.ok(sizes[1] < TITLE_UNIFORM_FONT, '只有超长的核心行缩小');
  assert.ok(estimateTextEm(longCore) * sizes[1] <= maxWidth, '缩后仍不超屏');
});

test('字号框：显式字号优先于自动缩字，默认仍防超屏', () => {
  // 2026-12-02 修「长标题填 100 却没变化、两边留白多」：fitFontSize 的缩字
  // 上限会让 68/100/200 全部塌缩到同一个值，字号框形同虚设。
  const long = 'THAILAND PROVINCE RANKING';
  const maxWidth = TITLE_CANVAS_WIDTH - 2 * TITLE_SIDE_PADDING;
  const fitCap = fitFontSize(long, TITLE_UNIFORM_FONT, maxWidth);
  assert.ok(fitCap < TITLE_UNIFORM_FONT, '长文本确实存在缩字上限');

  // 没动字号框（默认 68）：仍按 fitFontSize 缩到上限，默认观感不变、不超屏。
  const dflt = resolveTitleLayout({titleLines: {head: 'DATA', core: long, sub: 'TOP 10'}});
  assert.equal(dflt.lines[1].fontSize, fitCap, '默认仍自动缩字防超屏');
  assert.ok(estimateTextEm(long) * dflt.lines[1].fontSize <= maxWidth, '默认缩后不超屏');
  // 填了默认值 68 等同于没动。
  assert.equal(
    resolveTitleLayout({
      titleLines: {core: long},
      titleFontSizes: {head: 68, core: 68, sub: 68},
    }).lines[0].fontSize,
    fitCap,
    '填默认字号仍走自动缩字',
  );

  // 显式改过字号（≠ 68）：完全尊重用户填的值，长文本也变大、不再塌缩到上限。
  for (const size of [80, 100, 150, 200]) {
    const r = resolveTitleLayout({
      titleLines: {head: 'DATA', core: long, sub: 'TOP 10'},
      titleFontSizes: {head: 68, core: size, sub: 68},
    });
    assert.equal(r.lines[1].fontSize, size, `核心填 ${size} 就真的是 ${size}`);
    assert.equal(r.lines[0].fontSize, TITLE_UNIFORM_FONT, '头行没动仍保持默认');
    assert.equal(r.lines[2].fontSize, TITLE_UNIFORM_FONT, '次级行没动仍保持默认');
    assert.equal(r.lines[1].lineHeight, Math.round(size * TITLE_LINE_HEIGHT_RATIO),
      '行高/条带高度随之变化');
  }
  // 显式小字号同样直接生效。
  assert.equal(
    resolveTitleLayout({
      titleLines: {core: long},
      titleFontSizes: {head: 68, core: 40, sub: 68},
    }).lines[0].fontSize,
    40,
    '显式小字号不被自动缩字改动',
  );

  // 附言三行同理：长英文/泰文行填大字号直接生效，默认仍 22。
  const ps = ['数据来源', 'DATA SOURCE 2026', 'อัปเดตล่าสุด'];
  assert.deepEqual(
    resolveTitleLayout({titleLines: {}, postscript: ps}).postscript.map((l) => l.fontSize),
    [POSTSCRIPT_BASE_FONT, POSTSCRIPT_BASE_FONT, POSTSCRIPT_BASE_FONT],
    '附言默认仍是 22',
  );
  assert.deepEqual(
    resolveTitleLayout({
      titleLines: {}, postscript: ps, postscriptFontSizes: [100, 100, 100],
    }).postscript.map((l) => l.fontSize),
    [100, 100, 100],
    '附言三行显式字号全部生效（长行也不再被压）',
  );
});

test('附言：每行字号按原始行号对应，空行不占位也不错位', () => {
  const layout = resolveTitleLayout({
    titleLines: {core: 'TITLE'},
    postscript: ['第一行', '', '第三行'],
    postscriptFontSizes: ['40', '99', 18],
  });
  assert.deepEqual(
    layout.postscript.map((l) => l.text),
    ['第一行', '第三行'],
    '空行不占位',
  );
  assert.deepEqual(
    layout.postscript.map((l) => l.fontSize),
    [40, 18],
    '第 3 行仍用自己那个字号（不会被第 2 行的空行挤位错配）',
  );
  const defaultSizes = resolveTitleLayout({
    titleLines: {core: 'TITLE'},
    postscript: ['数据来源'],
  });
  assert.equal(defaultSizes.postscript[0].fontSize, POSTSCRIPT_BASE_FONT,
    '不填字号回落附言基础字号');
});

test('字号框：规整范围、非法回落、缺省回落', () => {
  assert.equal(normalizeFontSize(80, 68), 80);
  assert.equal(normalizeFontSize('80', 68), 80);
  assert.equal(normalizeFontSize('42.6', 68), 43, '四舍五入取整');
  assert.equal(normalizeFontSize('', 68), 68, '空白回落该行默认');
  assert.equal(normalizeFontSize('abc', 68), 68, '非数字回落该行默认');
  assert.equal(normalizeFontSize(Number.NaN, 68), 68);
  assert.equal(normalizeFontSize(-5, 68), FONT_SIZE_MIN, '负值夹到下限');
  assert.equal(normalizeFontSize(9999, 68), FONT_SIZE_MAX, '超大值夹到上限');
  assert.deepEqual(normalizeTitleFontSizes(undefined), {head: 68, core: 68, sub: 68});
  assert.deepEqual(normalizePostscriptFontSizes(undefined), [22, 22, 22]);
});

test('读数字号倍率：默认 1 逐像素不变，2 倍整套标尺等比放大', () => {
  // 规整：非法 / 非正回落 1，数字字符串也吃，越界夹到 [0.5, 4]。
  for (const bad of [undefined, null, '', 'abc', 0, -3, Number.NaN]) {
    assert.equal(normalizeLabelScale(bad), DEFAULT_LABEL_SCALE, `${String(bad)} 回落默认`);
  }
  assert.equal(normalizeLabelScale('2'), 2, '字符串倍率');
  assert.equal(normalizeLabelScale('1.25'), 1.25, '支持小数');
  assert.equal(normalizeLabelScale(0.1), LABEL_SCALE_MIN, '夹到下限');
  assert.equal(normalizeLabelScale(99), LABEL_SCALE_MAX, '夹到上限');

  // 内部默认 1：既有版面逐像素不变（三行 / 基线 / 字号 / 块 / 锚点）。
  const base = resolveLabelLayout(null);
  assert.deepEqual(resolveLabelLayout(null, 1), base, '显式 1 与缺省完全一致');
  assert.deepEqual(base.lines.map((l) => l.fontSize), [
    LABEL_FONT_SIZE.rank, LABEL_FONT_SIZE.name, LABEL_FONT_SIZE.value,
  ]);
  assert.deepEqual(base.box, {width: LABEL_BOX.width, height: LABEL_BOX.height});
  assert.equal(base.anchorY, LABEL_NAME_CENTER_Y);

  // 2 倍：字号 / 基线 / 文字块 / 行距 / 名字中心 / 避让上限一起等比放大。
  const m = scaledLabelMetrics(2);
  assert.equal(m.scale, 2);
  assert.deepEqual(m.font, {
    rank: LABEL_FONT_SIZE.rank * 2,
    name: LABEL_FONT_SIZE.name * 2,
    english: LABEL_FONT_SIZE.english * 2,
    value: LABEL_FONT_SIZE.value * 2,
  });
  assert.deepEqual(m.box, {width: LABEL_BOX.width * 2, height: LABEL_BOX.height * 2});
  assert.equal(m.nameCenterY, LABEL_NAME_CENTER_Y * 2);

  const twice = resolveLabelLayout(null, 2);
  assert.deepEqual(twice.lines.map((l) => l.fontSize),
    base.lines.map((l) => l.fontSize * 2), '每行字号都翻倍');
  assert.deepEqual(twice.lines.map((l) => l.baseline),
    base.lines.map((l) => l.baseline * 2), '行距也等比放大，行与行不会叠在一起');
  assert.deepEqual(twice.box, {width: LABEL_BOX.width * 2, height: LABEL_BOX.height * 2});
  assert.equal(twice.anchorY, LABEL_NAME_CENTER_Y * 2,
    '锚点等比放大，名字行中心仍压在府中心');

  // 落位：放大后的 box / anchorY 仍满足「块顶 = 府中心 − 锚点」。
  const bounds = {x0: 400, y0: 860, x1: 600, y1: 940};
  const panelBounds = {x0: 0, y0: 0, x1: 1080, y1: 1920};
  const placed = placeLabel({
    bounds, panelBounds, box: twice.box, anchorY: twice.anchorY,
  });
  const cy = (bounds.y0 + bounds.y1) / 2;
  assert.ok(Math.abs(placed.panel[1] + twice.anchorY - cy) < 0.5,
    '2 倍时目标行中心仍对齐府中心');

  // 四行 + 2 倍：追加行的基线与块高按放大后的行距走。
  const four = resolveLabelLayout(
    {provinceTh: true, provinceEn: true, value: true, unit: true}, 2,
  );
  assert.equal(four.lines.length, 4);
  assert.equal(
    four.box.height,
    LABEL_BOX.height * 2 + (LABEL_BASELINE.value - LABEL_BASELINE.name) * 2,
    '四行块高 = 放大后的三行块高 + 一行放大后的行距',
  );
});

test('读数字号倍率：网页 → 预览 → 审计 → 成片 → 产物全链路同源', () => {
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'scripts', 'web-server.mjs'), 'utf8');
  const map = fs.readFileSync(
    path.join(root, 'src', 'video', 'components', 'ThailandMap.tsx'), 'utf8',
  );
  const types = fs.readFileSync(path.join(root, 'src', 'types.ts'), 'utf8');
  const shared = fs.readFileSync(
    path.join(root, 'src', 'video', 'layout', 'labelPlacement.ts'), 'utf8',
  );

  // 共享模块：唯一一份倍率规整与等比放大标尺。
  assert.ok(/export const normalizeLabelScale/.test(shared), '共享模块提供倍率规整');
  assert.ok(/export const scaledLabelMetrics/.test(shared), '共享模块提供整套标尺放大');
  assert.ok(/rawScale\?: unknown/.test(shared), 'resolveLabelLayout 接受倍率参数');
  assert.ok(/m\.box\.height \+ \(lines\.length - 3\) \* m\.lineStep/.test(shared),
    '块高按放大后的行距计算');

  // 网页：输入框、默认 2、请求字段、自动重拉预览通道。
  assert.ok(/id="labelScale"/.test(html), '网页要有读数字号倍率输入框');
  assert.ok(/labelScale: "2"/.test(html), '网页默认 2 = 放大一倍');
  assert.ok(/labelScale: \$\("#labelScale"\)\.value/.test(html), 'titleState 要带上倍率');
  assert.ok(/data-title-input/.test(html), '复用自动持久化与重拉预览的通道');

  // 服务端：预览 + 生成各规整一次，落位 / 审计 / 预览读数 / 产物都带同一份。
  assert.equal((server.match(/normalizeLabelScale\(body\.labelScale\)/g) || []).length, 2,
    '预览与生成两个接口都要规整倍率');
  assert.equal(
    (server.match(/resolveLabelLayout\(displayColumns, labelScale\)/g) || []).length, 2,
    '安全区审计的落位也要用放大后的文字块',
  );
  assert.ok(/labelStyle\(labelScale\)/.test(server), '预览标尺按倍率放大');
  assert.ok(/resolveLabelLayout\(columns, labelScale\)/.test(server),
    '预览读数行按倍率放大');
  assert.ok(/scale: 1,/.test(server),
    'labelStyle.scale 恒为 1，避免与 4 分运镜全图缩放叠加成二次放大');
  assert.ok((server.match(/^\s*labelScale,$/gm) || []).length >= 4,
    '预览回显 / timeline / render props 都要写入实际生效的倍率');

  // 渲染端与类型。
  assert.ok(/resolveLabelLayout\(project\.displayColumns, project\.labelScale\)/.test(map));
  assert.ok(/\[project\.displayColumns, project\.labelScale\]/.test(map),
    'useMemo 依赖要包含倍率');
  assert.ok(/labelScale\?: number \| string/.test(types));
});

test('标题：次级颜色可自调，非法值回落橙；旧 title/subtitle 兼容', () => {
  assert.equal(normalizeSubColor('#00AAFF'), '#00AAFF');
  assert.equal(normalizeSubColor('#abc'), '#abc');
  assert.equal(normalizeSubColor('not-a-color'), TITLE_COLORS.sub);
  assert.equal(normalizeSubColor(null), TITLE_COLORS.sub);
  const themed = resolveTitleLayout({titleLines: {sub: 'X'}, titleSubColor: '#00AAFF'});
  assert.equal(themed.subColor, '#00AAFF');
  assert.equal(themed.lines.find((l) => l.key === 'sub').color, '#00AAFF');
  assert.deepEqual(
    normalizeTitleLines(undefined, 'OLD TITLE', 'OLD SUB'),
    {head: undefined, core: 'OLD TITLE', sub: 'OLD SUB'},
    '完全没给三行时旧单标题落核心、subtitle 落次级',
  );
  const legacy = resolveTitleLayout({title: 'OLD TITLE', subtitle: 'OLD SUB'});
  assert.deepEqual(legacy.lines.map((l) => l.key), ['core', 'sub']);
});

test('标题：附言三行过滤空行、支持数组与对象、最多三行', () => {
  assert.deepEqual(normalizePostscript(['A', '', '  ', 'B', 'C']), ['A']);
  assert.deepEqual(normalizePostscript(['A', 'B', 'C', 'D']), ['A', 'B', 'C']);
  assert.deepEqual(normalizePostscript({line1: 'A', line2: '', line3: 'B'}), ['A', 'B']);
  assert.deepEqual(normalizePostscript(null), []);
  const layout = resolveTitleLayout({postscript: ['数据来源', '', '2026-12-01']});
  assert.equal(layout.postscript.length, 2);
  assert.equal(layout.postscript[0].fontSize, POSTSCRIPT_BASE_FONT);
});

test('标题：UI / 预览 / 成片 / 服务端 / 字体 / 配色同源', () => {
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'scripts', 'web-server.mjs'), 'utf8');
  const video = fs.readFileSync(
    path.join(root, 'src', 'video', 'ThailandRankingVideo.tsx'), 'utf8',
  );
  const map = fs.readFileSync(
    path.join(root, 'src', 'video', 'components', 'ThailandMap.tsx'), 'utf8',
  );
  const fonts = fs.readFileSync(path.join(root, 'src', 'video', 'fonts.ts'), 'utf8');
  const placement = fs.readFileSync(
    path.join(root, 'src', 'video', 'layout', 'titleLayout.ts'), 'utf8',
  );

  // 网页：三行标题 + 颜色框 + 附言三输入框 + 六行字号框 + 间距框 + 状态持久化。
  for (const id of [
    'titleHead', 'titleCore', 'titleSub', 'titleSubColor', 'bandOpacity',
    'postscript1', 'postscript2', 'postscript3', 'postscriptGap', 'postscriptOffsetX',
    'titleHeadSize', 'titleCoreSize', 'titleSubSize',
    'postscript1Size', 'postscript2Size', 'postscript3Size',
    'labelScale',
  ]) {
    assert.ok(new RegExp(`id="${id}"`).test(html), `缺少 #${id}`);
  }
  assert.ok(/TITLE_SETTINGS_KEY/.test(html), '勾选要跨刷新保留');
  assert.equal(
    (html.match(/\.\.\.titleState\(\)/g) || []).length,
    2,
    '预览与生成两个请求都要带标题字段',
  );
  assert.ok(/titleLayout,/.test(html) && /titlePreview,/.test(html), '预览要消费服务端下发的版面');
  assert.ok(/const titleSvg = /.test(html), '预览要按版面画条带/三行/附言');
  assert.ok((html.match(/font-size="\$\{fs\}"/g) || []).length >= 2,
    '预览标题行与附言行都逐行读取 line.fontSize，字号框改动能实时看到');
  assert.ok(/@font-face[\s\S]{0,220}Kanit-Bold\.ttf/.test(html), '预览页要加载 Kanit');
  assert.ok(/stroke: #c7d3db/.test(html), '预览府界与 theme 同源');
  assert.ok(/fill="rgb\(\$\{c\.slice/.test(html),
    '白条带 fill 必须是合法的 rgb(...) 颜色（不能写成 255,255,255）');

  // 共享模块：唯一一份排版定义。
  assert.ok(/export const resolveTitleLayout/.test(placement));
  assert.ok(/export const fitFontSize/.test(placement));
  assert.ok(/TITLE_UNIFORM_FONT/.test(placement), '统一基础字号常量（缺省时三行等大）');
  assert.ok(/normalizeTitleFontSizes/.test(placement), '标题每行独立字号规整');
  assert.ok(/normalizePostscriptFontSizes/.test(placement), '附言每行独立字号规整');
  assert.ok(/titleSizes\[key\]/.test(placement), '每行用自己那个字号框的值');
  assert.ok(/postscriptSlots/.test(placement), '附言按原始行号取字号（空行不错位）');
  // 「显式字号优先」：修「长标题填 100 没变化」，同时保证默认观感不变。
  assert.ok(placement.includes('const resolveUserFontSize'),
    '共享模块提供「显式字号优先」解析');
  assert.ok(/size !== fallback/.test(placement), '只有不等于默认字号才跳过自动缩字');
  assert.ok((placement.match(/resolveUserFontSize\(/g) || []).length >= 2,
    '标题行与附言行这两处调用都走该解析');
  assert.ok(/estimateTextEm/.test(placement), '保守 em 估宽（修双重折扣漏缩）');
  assert.ok(!/export const TITLE_CHAR_WIDTH/.test(placement), '旧的双重折扣系数不再导出');
  assert.ok(!/export const visualLength/.test(placement), '旧的视觉长度折算不再导出');
  assert.ok(!/length \* TITLE_CHAR_WIDTH \* base/.test(placement), '旧的双重折扣公式必须移除');
  assert.ok(/bandPaddingY/.test(server), '服务端下发条带内边距');
  assert.ok(/preview\.bandPaddingY/.test(html), '预览按内边距垂直居中');

  // 渲染端：三行 + 条带 + 附言 + 字体 + 读数深蓝。
  assert.ok(/resolveTitleLayout\(\{/.test(video));
  assert.ok(/background: titleLayout\.bandColor/.test(video),
    '成片条带按规整后的 bandColor 画（透明度可调）');
  assert.ok(/titleLayout\.postscript\.map/.test(video), '成片要有附言三行');
  assert.ok(/import "\.\/fonts"/.test(video), '成片要加载 Kanit');
  assert.ok(/staticFile\(file\)/.test(fonts), '字体走 Remotion staticFile');
  assert.ok(/theme\.readoutInk/.test(map), '成片读数改深蓝');
  // 片尾：回到全图 / 全部读数回来时不再显示标题与附言（2026-12-03 用户要求去掉）。
  assert.ok(!/finaleTitleOpacity/.test(video), '片尾独立的标题淡入曲线必须移除');
  assert.ok(!/Math\.max\(introTitleOpacity, finaleTitleOpacity\)/.test(video),
    '开场淡出与片尾淡入取 max 的旧逻辑必须移除');
  assert.ok(!/timeline\.finaleAt, timeline\.finaleAt \+ TITLE_FADE_FRAMES/.test(video),
    '片尾淡入插值必须移除');
  assert.ok(/frame >= timeline\.finaleAt \? 0 : introTitleOpacity/.test(video),
    'finaleAt 之后标题透明度强制归零，片尾一定没有标题与附言');

  // 服务端：预览下发、生成写 props/timeline、审计按真实高度。
  assert.ok(/titleLayoutModule = await import/.test(server), '服务端加载共享模块');
  assert.ok(/titlePreview: titleLayoutModule/.test(server), '预览下发条带配色常量');
  assert.ok((server.match(/normalizeTitleLines\(/g) || []).length >= 2,
    'timeline 与 renderProps 都要规整标题三行');
  assert.ok(/titleSubColor: titleLayout\?\.subColor/.test(server), '次级颜色写进产物');
  assert.ok(/titleTopY \+ titleLayout\.totalHeight/.test(server),
    '安全区审计按真实条带/附言高度');
  assert.ok(/postscript: titleLayoutModule/.test(server), '附言写进产物');
  // 「与标题间隔距离」：网页输入框 → 两个请求 → 共享模块规整 → 预览 / 产物 /
  // 安全区审计 / 成片，全链路同源。
  assert.ok(/id="postscriptGap"/.test(html), '网页有「与标题间隔距离」输入框');
  assert.ok(/postscriptGap:.*#postscriptGap/.test(html),
    '预览与生成请求都带上间距');
  assert.ok((server.match(/postscriptGap: body\.postscriptGap/g) || []).length >= 2,
    '预览与生成的 resolveTitleLayout 都消费间距');
  assert.ok(/postscriptGap: titleLayout\.postscriptGap/.test(server),
    '预览下发规整后实际生效的间距（不是写死常量）');
  assert.ok(/postscriptGap: titleLayout\?\.postscriptGap/.test(server),
    'timeline 与 renderProps 写入间距');
  assert.ok(/paddingTop: titleLayout\.postscriptGap/.test(video),
    '成片附言按可配置间距排布');
  assert.ok(/postscriptGap: project\.postscriptGap/.test(video),
    '渲染端把项目参数交给 resolveTitleLayout');
  assert.ok(/export const normalizePostscriptGap/.test(placement),
    '共享模块提供间距规整');
  // 「附言整体平移」：网页输入框 → 两个请求 → 共享模块规整 → 预览 / 产物 /
  // 成片，全链路同源（正数右移 / 负数左移）。
  assert.ok(html.includes('id="postscriptOffsetX"'), '网页有「附言整体平移」输入框');
  assert.ok(html.includes('min="-600"'), '平移框允许填负数');
  assert.ok(html.includes('postscriptOffsetX: $("#postscriptOffsetX").value'),
    '预览与生成请求共用 titleState 带上平移');
  assert.ok((server.match(/postscriptOffsetX: body.postscriptOffsetX/g) || []).length >= 2,
    '预览与生成的 resolveTitleLayout 都消费平移');
  assert.ok(server.includes('postscriptOffsetX: titleLayout.postscriptOffsetX'),
    '预览下发规整后实际生效的平移');
  assert.ok((server.match(/postscriptOffsetX: titleLayout/g) || []).length >= 3,
    'timeline / renderProps / titlePreview 都写入平移');
  assert.ok(video.includes('translateX(${titleLayout.postscriptOffsetX}px)'),
    '成片附言块按平移整体位移');
  assert.ok(video.includes('postscriptOffsetX: project.postscriptOffsetX'),
    '渲染端把项目参数交给 resolveTitleLayout');
  assert.ok(html.includes('preview.postscriptOffsetX'),
    '预览把平移加到右对齐锚点 psRight');
  assert.ok(placement.includes('export const normalizePostscriptOffsetX'),
    '共享模块提供平移规整');
  // 「条带透明度」：网页输入框 → 两个请求 → 共享模块规整 → 预览 / 产物 /
  // 成片全链路同源（0 = 全透明，1 = 全白实心，缺省 0.4 与旧版面等价）。
  assert.ok(/id="bandOpacity"/.test(html), '网页有「条带透明度」输入框');
  assert.ok(/bandOpacity: \$\("#bandOpacity"\)\.value/.test(html),
    '预览与生成请求共用 titleState 带上透明度');
  assert.ok((server.match(/bandOpacity: body\.bandOpacity/g) || []).length >= 2,
    '预览与生成的 resolveTitleLayout 都消费透明度');
  assert.ok(/band:\s*titleLayout\?\.bandColor/.test(server),
    '预览下发规整后实际生效的 bandColor（不是写死常量）');
  assert.ok((server.match(/bandOpacity: titleLayout\?\.bandOpacity/g) || []).length >= 2,
    'timeline 与 renderProps 都写入规整后的透明度');
  assert.ok(/titlePreview:[\s\S]{0,900}titleLayout\?\.bandOpacity/.test(server),
    'titlePreview 也回显规整后的透明度');
  assert.ok(/bandOpacity: project\.bandOpacity/.test(video),
    '渲染端把项目参数交给 resolveTitleLayout');
  assert.ok(/background: titleLayout\.bandColor/.test(video),
    '成片条带读规整后的颜色');
  assert.ok(html.includes('preview.band'), '预览按服务端下发的 band 画条带');
  assert.ok(/export const normalizeBandOpacity/.test(placement) &&
    /export const bandColorFor/.test(placement),
    '共享模块提供透明度规整与 rgba 拼接');
  assert.ok(/bandColorFor\(bandOpacity\)/.test(placement),
    'resolveTitleLayout 输出同源的 bandColor');
  // 六行字体大小：网页输入框 → 两个请求 → 共享模块规整 → 产物 / 渲染端同源。
  assert.ok(/titleFontSizes: \{/.test(html) && /postscriptFontSizes: \[/.test(html),
    '预览与生成请求都带六行字号');
  assert.ok((server.match(/titleFontSizes: body\.titleFontSizes/g) || []).length >= 2,
    '预览与生成的 resolveTitleLayout 都消费标题字号');
  assert.ok(/normalizeTitleFontSizes/.test(server) && /normalizePostscriptFontSizes/.test(server),
    'timeline 与 renderProps 写入规整后的字号');
  assert.ok(/titleFontSizes: project\.titleFontSizes/.test(video) &&
    /postscriptFontSizes: project\.postscriptFontSizes/.test(video),
    '渲染端把项目字号交给 resolveTitleLayout');
  assert.ok(/"\.ttf": "font\/ttf"/.test(server), '字体静态路由有正确 MIME');
});

/* -------------------------------------------------------------------------- *
 * 排名数值小数位：3 位 → 7 位（2026-12-06）
 *
 * 旧实现散落 5 处 `Number(value).toLocaleString()`，不传 options 时按
 * Intl.NumberFormat 默认 maximumFractionDigits=3 格式化，0.1234567 会被显示
 * 成 0.123。现在统一到共享的 formatRankingValue（最多 7 位）。
 * -------------------------------------------------------------------------- */

test('数值格式：最多 7 位小数，3 位以内 / 整数逐字符不变', () => {
  assert.equal(VALUE_MAX_FRACTION_DIGITS, 7);
  assert.equal(formatRankingValue(0.1234567), '0.1234567', '7 位小数完整保留');
  assert.equal(formatRankingValue(1797293.1234567), '1,797,293.1234567',
    '千分位与 7 位小数共存');
  assert.equal(formatRankingValue(1.23456789), '1.2345679', '超过 7 位四舍五入');
  assert.equal(formatRankingValue(0.00000012345), '0.0000001', '微小值不再变成 0');
  assert.equal(formatRankingValue(1797293), '1,797,293', '整数不变');
  assert.equal(formatRankingValue(850), '850', '不补零成 850.0000000');
  assert.equal(formatRankingValue(1234.5), '1,234.5', '短小数不变');
  assert.equal(formatRankingValue(0.123), '0.123', '3 位以内与旧版一致');
  assert.equal(formatRankingValue(NaN), 'NaN', '非数值与原 toLocaleString 语义一致');
  assert.equal(formatRankingValue(undefined), '');
});

test('数值格式：画面读数（含单位）与 valueLabel 优先规则仍生效', () => {
  const row = {rank: 4, provinceTh: 'เชียงใหม่', value: 0.1234567, unit: 'คน'};
  assert.equal(buildLabelText(row, DEFAULT_DISPLAY_COLUMNS, '').value, '0.1234567 คน');
  // 行级 valueLabel 是用户自定义的显示文本，仍优先于数值格式化。
  assert.equal(
    buildLabelText({...row, valueLabel: '约 1.2345678'}, DEFAULT_DISPLAY_COLUMNS, '').value,
    '约 1.2345678 คน',
  );
  // 取消「单位」后只剩数值；取消「数值」后只剩单位。
  assert.equal(
    buildLabelText(row, {...DEFAULT_DISPLAY_COLUMNS, unit: false}, '').value,
    '0.1234567',
  );
});

test('数值格式：成片 / 预览 / TTS / 网页解说词 / 表格五处同源', () => {
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'scripts', 'web-server.mjs'), 'utf8');
  const placement = fs.readFileSync(
    path.join(root, 'src', 'video', 'layout', 'labelPlacement.ts'), 'utf8');
  const narration = fs.readFileSync(
    path.join(root, 'src', 'timeline', 'narration.ts'), 'utf8');

  assert.ok(/export const VALUE_MAX_FRACTION_DIGITS = 7/.test(placement),
    '共享模块定义 7 位上限');
  assert.ok(/maximumFractionDigits: VALUE_MAX_FRACTION_DIGITS/.test(placement) &&
    /toLocaleString\("en-US"/.test(placement),
    '共享模块固定 locale 并按上限格式化');
  assert.ok(/const valueText = row\.valueLabel \?\? formatRankingValue\(row\.value\)/.test(placement),
    'buildLabelText（成片读数）走共享函数');
  assert.ok(/formatRankingValue\(ranking\.value\)/.test(narration),
    'narration.ts 的兜底解说词走共享函数');
  assert.ok(/const formatRankingValue = \(value\) =>/.test(server) &&
    /labelPlacementModule\.formatRankingValue\(value\)/.test(server),
    '服务端包装函数优先复用共享模块');
  assert.ok(/formatRankingValue\(row\.value\)/.test(server), '预览读数走同一个函数');
  assert.ok(/formatRankingValue\(ranking\.value\)/.test(server), 'TTS 兜底文案走同一个函数');
  assert.ok(/const VALUE_MAX_FRACTION_DIGITS = 7/.test(html) &&
    /formatRankingValue\(ranking\.value\)/.test(html), '网页解说词内联等价实现');
  assert.ok(/input\.step = key === "value" \? "0\.0000001" : "1"/.test(html),
    '表格数值列放开到 7 位小数（名次列仍是整数）');
  // 旧的裸格式化调用不能复活：这些具体写法一旦出现就回落到 3 位。
  for (const [name, src] of [
    ['预览页', html], ['服务端', server], ['解说词模块', narration], ['排版模块', placement],
  ]) {
    assert.ok(!/Number\((?:ranking|row)\.value\)\.toLocaleString\(\)/.test(src),
      `${name} 不应再有不带 options 的裸 toLocaleString()`);
  }
});
