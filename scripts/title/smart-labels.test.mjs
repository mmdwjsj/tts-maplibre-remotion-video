/**
 * 智能府级标签（两阶段）验收测试 —— 2026-12-09。
 *
 * 覆盖用户拍板的四条铁律：
 *  1. 显示列 4 项，隐藏的列不占矩形宽高
 *  2. 片尾隐藏数值时只剩两位编号
 *  3. 字号固定，任何情况下都不缩小
 *  4. 放不下受控溢出，编号之间不允许重叠
 * 外加用户特别指出的技术陷阱：四角都在多边形内 ≠ 整个矩形在内。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as G from '../../labels/geometry.mjs';
import * as E from '../../labels/engine.mjs';
import {loadFont, measureLabel} from '../../labels/ttf-metrics.mjs';
import {
  computeSmartLayout,
  clearSmartLayoutCache,
  pickViewport,
} from '../../labels/smart-layout.mjs';
import * as F from '../../src/framing/resolveViewport.ts';
import * as Q from '../../src/framing/quadCamera.ts';
import * as S from '../../src/safearea/safeArea.ts';
import * as L from '../../src/video/layout/labelPlacement.ts';
import {
  normalizeSmartLabels,
  normalizeSmartLabelLayout,
  pickSmartViewport,
} from '../../src/video/layout/smartLabelLayout.ts';

const read = (p) => fs.readFileSync(p, 'utf8');
const geo = JSON.parse(read('src/data/thailand-provinces.geo.json'));
const safeArea = S.resolveSafeArea(
  JSON.parse(read('src/config/safe-area.config.json')), {},
);
const rankings5 = JSON.parse(read('public/data/rankings.json'));
const generated = JSON.parse(read('out/generated/gender.props.json'));
const rankings10 = (generated.project ?? generated).rankings ?? rankings5;

const buildArgs = ({
  rankings = rankings5,
  columns = {provinceTh: true, value: true, unit: true},
  scale = 2,
  hideFinaleValues = true,
  cameraMode = 'quad',
} = {}) => {
  const displayColumns = L.normalizeDisplayColumns(columns);
  return {
    framingModule: F,
    quadCameraModule: Q,
    geo,
    body: {rankings, framing: {}, cameraMode, unit: ''},
    safeArea,
    labelLayout: L.resolveLabelLayout(displayColumns, scale),
    displayColumns,
    hideFinaleValues,
    buildLabelText: L.buildLabelText,
  };
};

/* -------------------------------------------------------------------------- *
 * 几何：凹边界陷阱 / 多部件 / Polylabel / 安全距离
 * -------------------------------------------------------------------------- */

test('四角都在府内不代表整个矩形在府内（凹边界陷阱）', () => {
  // U 形：中间 x∈[80,120]、y∈[80,200] 是从底部凹进去的缺口。
  const ring = [
    [0, 0], [200, 0], [200, 200], [120, 200], [120, 80],
    [80, 80], [80, 200], [0, 200], [0, 0],
  ];
  const province = {polygons: [[ring]]};
  const corners = G.rectCorners(100, 120, 60, 40, 0);
  assert.equal(
    corners.every(([x, y]) => G.pointInProvince(x, y, province.polygons)),
    true,
    '这个例子的四个角必须都在多边形内，否则测试本身没构造出陷阱',
  );
  assert.equal(
    G.rectangleCoverage(100, 120, 60, 40, 0, province, 0).inside,
    false,
    '矩形横跨凹口，严格覆盖检测必须判 false',
  );
  assert.equal(
    G.rectangleCoverage(40, 120, 60, 40, 0, province, 0).inside,
    true,
    '移到实体区后应判 true',
  );
});

test('安全距离与最大可容纳矩形过滤', () => {
  const ring = [[0, 0], [200, 0], [200, 200], [0, 200], [0, 0]];
  const province = {polygons: [[ring]]};
  assert.equal(G.rectangleCoverage(100, 100, 40, 20, 0, province, 4).inside, true);
  assert.equal(G.rectangleCoverage(8, 100, 40, 20, 0, province, 4).inside, false);
  const fit = G.maxFitSize(100, 100, 0, province);
  assert.equal(fit.width, 200);
  assert.equal(fit.height, 200);
});

test('多部件多边形与洞的点判定', () => {
  const outer = [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]];
  const hole = [[40, 40], [60, 40], [60, 60], [40, 60], [40, 40]];
  const island = [[200, 0], [220, 0], [220, 20], [200, 20], [200, 0]];
  const polygons = [[outer, hole], [island]];
  assert.equal(G.pointInProvince(20, 20, polygons), true);
  assert.equal(G.pointInProvince(50, 50, polygons), false, '洞内不算府内');
  assert.equal(G.pointInProvince(210, 10, polygons), true, '第二个部件也算府内');
  assert.equal(G.pointInProvince(150, 50, polygons), false);
});

test('Polylabel 找到的是府内距所有边界最远的点', () => {
  const ring = [[0, 0], [200, 0], [200, 100], [0, 100], [0, 0]];
  const province = {polygons: [[ring]]};
  const pole = G.polylabel(province.polygons, 0.2);
  assert.equal(G.pointInProvince(pole.x, pole.y, province.polygons), true);
  assert.ok(Math.abs(pole.distance - 50) < 1.5, `内切半径应≈50，实得 ${pole.distance}`);
  assert.ok(
    pole.distance >= G.signedDistance(10, 10, province.polygons),
    '角落点的带符号距离必须更小',
  );
});

/* -------------------------------------------------------------------------- *
 * 真实字形矩形：隐藏的列不占宽高、字号恒定
 * -------------------------------------------------------------------------- */

test('真实字形矩形：隐藏的列既不占宽也不占高', () => {
  const font = loadFont('public/fonts/Kanit-Bold.ttf');
  const full = measureLabel(font, [
    {text: '01', fontSize: 36, letterSpacing: 2},
    {text: 'กรุงเทพมหานคร', fontSize: 54},
    {text: '1,250 คะแนน', fontSize: 40},
  ]);
  const rankOnly = measureLabel(font, [
    {text: '01', fontSize: 36, letterSpacing: 2},
  ]);
  assert.ok(rankOnly.width < full.width / 3, '只剩编号时矩形必须明显变窄');
  assert.equal(rankOnly.lines.length, 1);
  assert.equal(full.lines.length, 3);
  assert.ok(rankOnly.height < full.height);
});

test('引擎里不存在缩小字号的代码路径', () => {
  const engine = read('labels/engine.mjs');
  const layout = read('labels/smart-layout.mjs');
  assert.doesNotMatch(engine, /fontSize\s*\*=\s*|fontSize\s*=\s*.*\*\s*0\./);
  assert.doesNotMatch(layout, /fontSize\s*\*=\s*/);
});

/* -------------------------------------------------------------------------- *
 * 两阶段布局：内容 / 碰撞 / 字号 / 锚点 / 确定性 / 同源
 * -------------------------------------------------------------------------- */

test('两阶段：片尾隐藏数值时只有编号，单府阶段按显示列', () => {
  clearSmartLayoutCache();
  const result = computeSmartLayout(buildArgs({rankings: rankings5}));
  const target = result.viewports.find((v) => v.key === 'target');
  assert.equal(target.finale.items.length, rankings5.length);
  for (const item of target.finale.items) {
    assert.equal(item.lines.length, 1, `${item.provinceId} 片尾只能有编号一行`);
    assert.equal(item.lines[0].key, 'rank');
    assert.match(item.text, /^\d{2}$/);
  }
  assert.ok(target.solo.items.every((item) => item.lines.length >= 2));
  assert.ok(
    target.solo.items.every((item) => item.width > target.finale.items[0].width),
    '单府读数矩形必须比纯编号矩形宽',
  );
});

test('片尾不隐藏数值时按显示列画完整读数', () => {
  clearSmartLayoutCache();
  const result = computeSmartLayout(buildArgs({
    rankings: rankings5, hideFinaleValues: false,
  }));
  const finale = result.viewports[0].finale;
  assert.ok(finale.items.every((item) => item.lines.length >= 2));
});

test('10 府 × 全部稳定视口：零碰撞、零需人工、字号集合恒定', () => {
  clearSmartLayoutCache();
  const result = computeSmartLayout(buildArgs({rankings: rankings10}));
  assert.equal(result.viewports.length, 6, 'quad 模式应有 target/country/4 分区');
  for (const viewport of result.viewports) {
    assert.equal(
      viewport.finale.stats.collisions, 0,
      `${viewport.key} 片尾编号出现重叠`,
    );
    assert.equal(viewport.finale.stats.needsManual, 0);
    assert.equal(viewport.solo.stats.collisions, 0, '单府阶段不与其它读数避让');
    assert.equal(viewport.finale.stats.fontSizeSet.length, 1, '字号不许变化');
    assert.equal(viewport.solo.items.length, rankings10.length);
  }
});

test('经纬度锚点投影回屏幕与布局坐标一致', () => {
  clearSmartLayoutCache();
  const result = computeSmartLayout(buildArgs({rankings: rankings5}));
  const key = result.viewports[0].key;
  const viewport = key === 'target'
    ? F.resolveViewport(geo, rankings5.map((r) => r.provinceId), {}, F.MAP_STAGE, {
        fitRect: safeArea.mapRect, mapRect: safeArea.mapRect,
        labelRect: safeArea.labelRect, keepOutRect: safeArea.interactiveGapRect,
      })
    : null;
  assert.ok(viewport, '第一个视口必须是 target');
  const projection = F.createProjection(viewport);
  for (const item of result.viewports[0].finale.items) {
    const point = projection(item.geoAnchor);
    assert.ok(point);
    assert.ok(Math.hypot(point[0] - item.x, point[1] - item.y) < 0.01);
  }
});

test('同一输入确定性、预览与生成同源（同视口逐字节一致）', () => {
  clearSmartLayoutCache();
  const args = buildArgs({rankings: rankings5});
  const full = computeSmartLayout(args);
  const again = computeSmartLayout(args);
  assert.equal(JSON.stringify(full), JSON.stringify(again));
  const preview = computeSmartLayout({
    ...args, viewportKeys: ['target', 'country'],
  });
  assert.equal(preview.viewports.length, 2);
  for (const vp of preview.viewports) {
    const counterpart = full.viewports.find((v) => v.key === vp.key);
    // 预览附带 previewX/Y，成片没有；去掉这两个字段后布局本身必须一致。
    const strip = (layout) => JSON.parse(JSON.stringify(layout, (k, v) =>
      k === 'previewX' || k === 'previewY' ? undefined : v,
    ));
    assert.deepEqual(strip(vp), strip(counterpart));
  }
});

test('视口挑选在 TS 与 mjs 两侧口径一致', () => {
  clearSmartLayoutCache();
  const result = computeSmartLayout(buildArgs());
  for (const viewport of result.viewports) {
    const framing = {scale: viewport.scale, translate: viewport.translate};
    assert.equal(
      pickSmartViewport(result.viewports, framing).key,
      pickViewport(result.viewports, framing).key,
    );
  }
});

/* -------------------------------------------------------------------------- *
 * 开关规整与接线：默认关闭、字段缺席逐帧不变
 * -------------------------------------------------------------------------- */

test('开关规整：只认真布尔，缺省一律 false', () => {
  assert.equal(normalizeSmartLabels(true), true);
  assert.equal(normalizeSmartLabels(false), false);
  assert.equal(normalizeSmartLabels(undefined), false);
  assert.equal(normalizeSmartLabels('true'), false);
  assert.equal(normalizeSmartLabels(1), false);
  assert.equal(normalizeSmartLabels(null), false);
});

test('布局规整：脏数据回落到「不启用」', () => {
  assert.equal(normalizeSmartLabelLayout(undefined), null);
  assert.equal(normalizeSmartLabelLayout({}), null);
  assert.equal(normalizeSmartLabelLayout({viewports: []}), null);
  assert.equal(normalizeSmartLabelLayout({viewports: [{scale: 1}]}), null);
});

test('接线：开关关闭时服务端不下发任何智能字段', () => {
  const server = read('scripts/web-server.mjs');
  assert.match(server, /normalizeSmartLabels\(body\.smartLabels\)/);
  assert.match(server, /viewportKeys: SMART_PREVIEW_VIEWPORTS/);
  assert.match(server, /viewportKeys: null/);
  assert.match(server, /\.\.\.\(smartLabels\.enabled\s*\?\s*\{ smartLabels: true, smartLabelLayout: smartLabels\.layout \}/);
  assert.match(server, /smartLabels: smartLabels\.enabled/);
});

test('接线：渲染端只在开关打开时走新路径并加载同款字体', () => {
  const src = read('src/video/components/ThailandMap.tsx');
  assert.match(src, /normalizeSmartLabels\(project\.smartLabels\)/);
  assert.match(src, /normalizeSmartLabelLayout\(project\.smartLabelLayout\)/);
  assert.match(src, /pickSmartViewport\(smartLayout\.viewports, framing\)/);
  assert.match(src, /smartStageOf\(smartViewport, inFinale\)/);
  assert.match(src, /if \(smartOn\) \{\s*[\s\S]*?ensureKanitFonts\(\)/);
  assert.match(src, /fontFamily=\{SMART_FONT_FAMILY\}/);
  // 字体不再 import 即触发，否则默认关闭时标题字体会变。
  const fonts = read('src/video/fonts.ts');
  assert.doesNotMatch(fonts, /^ensureKanitFonts\(\);/m);
});

test('接线：网页复选框默认不勾选且两条请求都带开关', () => {
  const html = read('public/index.html');
  assert.match(html, /id="smartLabels" type="checkbox" \/>/);
  assert.match(html, /readStored\(SMART_LABELS_KEY, "false"\)/);
  const spreads = html.match(/\.\.\.smartLabelsState\(\)/g) || [];
  assert.equal(spreads.length, 2, '预览与生成请求各一处');
  const types = read('src/types.ts');
  assert.match(types, /smartLabels\?: boolean/);
  assert.match(types, /smartLabelLayout\?: SmartLabelLayout \| null/);
});

test('片尾锚点归属：07 不再偏离夜功府（连续微调环 + 中心归属约束）', () => {
  clearSmartLayoutCache();
  const result = computeSmartLayout(buildArgs({rankings: rankings10}));
  for (const viewport of result.viewports) {
    // 零重叠与字号恒定仍是硬约束，不因为「贴回府上」而让步。
    assert.equal(viewport.finale.stats.collisions, 0, `${viewport.key} 出现重叠`);
    assert.equal(viewport.finale.stats.fontSizeSet.length, 1, '字号不许被改小');
    assert.equal(viewport.finale.stats.needsManual, 0);
    const seven = viewport.finale.items.find((item) => item.id === 'TH-75');
    assert.ok(seven, '10 府数据里应有 TH-75 夜功府');
    // 修复前 TH-75 被推到 64px 外的海面上；现在必须贴着自己的府。
    assert.equal(seven.centerInside, true, `${viewport.key} 07 中心跑出府外`);
    assert.ok(seven.shiftPx <= 16, `${viewport.key} 07 偏离 ${seven.shiftPx}px`);
    assert.ok(seven.outsideArea < 1400, `${viewport.key} 07 整个矩形掉在府外`);
  }
  // 独立几何复核：不信任引擎自报字段，直接用真实府多边形再判一次。
  const country = result.viewports.find((v) => v.key === 'country');
  const projection = F.createProjection(country);
  const feature = geo.features.find((f) =>
    String(f.properties.provinceId).toUpperCase() === 'TH-75');
  const [province] = G.projectProvinces({features: [feature]}, projection, 0.6);
  const seven = country.finale.items.find((item) => item.id === 'TH-75');
  assert.equal(G.pointInProvince(seven.x, seven.y, province.polygons), true);
});

test('接线：「移动分区框」默认关闭，锁定态让点击穿透到框内读数', () => {
  const html = read('public/index.html');
  assert.match(html, /id="zoneMoveEnabled" type="checkbox" \/>/);
  assert.match(html, /readStored\(ZONE_MOVE_KEY, "false"\)/);
  assert.match(html, /\$\("#zoneMoveRow"\)\.hidden = !quadOn;/);
  assert.match(
    html,
    /\.map #zoneLayer\.locked,[\s\S]*?pointer-events: none;/,
    '锁定层必须整层不吃指针事件',
  );
  assert.match(html, /if \(!zoneMoveValue\(\)\) return;/, '拖框入口要有开关守卫');
  assert.match(
    html,
    /zoneMoveValue\(\)\s*\?\s*\{ static: true, ignoreOffset: true \}/,
    '编辑框模式读数静态、编辑内容模式读数可拖',
  );
  // 纯预览 UI 开关：服务端 / render props 不该知道它存在。
  assert.doesNotMatch(read('scripts/web-server.mjs'), /zoneMove/);
});
