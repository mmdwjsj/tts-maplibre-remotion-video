/**
 * 片头「单位」（unitOverlay）的排版规整与同源断言 —— 2026-12-06。
 *
 * 这一栏是「3 / 视频与 TTS 设置」里「输出文件名」上方新增的文本框：留空不画，
 * 有值时落在附言下方 250px 的蓝色海洋区域，右对齐、沿用附言样式，显示时机
 * 与标题 / 附言完全一致。几何量 topFromBand / right 只在 titleLayout.ts 里
 * 算一次，预览 SVG、成片 header、服务端下发共用，所以这里既测规整，也用静态
 * 断言锁住「三处都读同一份」的接线。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {
  resolveTitleLayout,
  normalizeUnitOverlayText,
  normalizeUnitOverlayOffsetX,
  normalizeUnitOverlayOffsetY,
  normalizeUnitOverlayFontSize,
  UNIT_OVERLAY_OFFSET_X,
  UNIT_OVERLAY_OFFSET_Y,
  UNIT_OVERLAY_BASE_FONT,
  TITLE_CANVAS_WIDTH,
  POSTSCRIPT_SIDE_PADDING,
  TITLE_COLORS,
  POSTSCRIPT_HALO_WIDTH,
} from '../../src/video/layout/titleLayout.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

/** 网页默认版面：标题只有核心行，附言只有第一行「数据来源」。 */
const BASE = {
  titleLines: {head: '', core: 'THAILAND PROVINCE RANKING', sub: ''},
  postscript: ['数据来源', '', ''],
  postscriptGap: '180',
  postscriptOffsetX: '5',
};

test('「单位」留空 / 缺省 / 非字符串一律不画，且不影响原版面', () => {
  const without = resolveTitleLayout(BASE);
  assert.equal(without.unitOverlay, null);

  for (const blank of ['', '   ', undefined, null, 42, {}, []]) {
    const layout = resolveTitleLayout({...BASE, unitOverlay: blank});
    assert.equal(layout.unitOverlay, null, `blank=${String(blank)}`);
    // 单位块不占文档流，安全区审计用的 header 高度必须逐像素不变。
    assert.equal(layout.totalHeight, without.totalHeight);
    assert.equal(layout.bandHeight, without.bandHeight);
    assert.equal(layout.postscriptHeight, without.postscriptHeight);
  }
  assert.equal(normalizeUnitOverlayText('  单位：人  '), '单位：人');
});

test('默认值：字号 22 / 左右 0 / 上下 250，几何量与附言同源', () => {
  const layout = resolveTitleLayout({...BASE, unitOverlay: '单位：人'});
  const unit = layout.unitOverlay;
  assert.ok(unit);
  assert.equal(unit.text, '单位：人');
  assert.equal(unit.fontSize, UNIT_OVERLAY_BASE_FONT);
  assert.equal(unit.offsetX, UNIT_OVERLAY_OFFSET_X);
  assert.equal(unit.offsetY, UNIT_OVERLAY_OFFSET_Y);
  // topFromBand 相对条带顶（= 成片 header 的 top）；预览用 bandTop + 它。
  assert.equal(unit.topFromBand, layout.totalHeight + UNIT_OVERLAY_OFFSET_Y);
  // 右对齐锚点：与附言共用右侧留白，默认不带附言自己的整体平移。
  assert.equal(unit.right, TITLE_CANVAS_WIDTH - POSTSCRIPT_SIDE_PADDING);
  assert.equal(unit.color, TITLE_COLORS.postscript);
  assert.equal(unit.halo, TITLE_COLORS.postscriptHalo);
  assert.equal(unit.haloWidth, POSTSCRIPT_HALO_WIDTH);
  // 附言三行整体平移只作用于附言，不把单位一起带走（两个框各自独立）。
  assert.equal(layout.postscriptOffsetX, 5);
});

test('左右 / 上下平移：可负、夹取到范围、非法值回落默认', () => {
  const shifted = resolveTitleLayout({
    ...BASE,
    unitOverlay: 'UNIT',
    unitOverlayOffsetX: '-120',
    unitOverlayOffsetY: '-40',
  }).unitOverlay;
  assert.equal(shifted.offsetX, -120);
  assert.equal(shifted.offsetY, -40);
  assert.equal(shifted.right, TITLE_CANVAS_WIDTH - POSTSCRIPT_SIDE_PADDING - 120);
  assert.equal(
    shifted.topFromBand,
    resolveTitleLayout(BASE).totalHeight - 40,
  );

  assert.equal(normalizeUnitOverlayOffsetX('99999'), 600);
  assert.equal(normalizeUnitOverlayOffsetX('-99999'), -600);
  assert.equal(normalizeUnitOverlayOffsetY('99999'), 1200);
  assert.equal(normalizeUnitOverlayOffsetY('-99999'), -1200);
  for (const bad of ['', 'abc', NaN, Infinity, null, {}, []]) {
    assert.equal(normalizeUnitOverlayOffsetX(bad), UNIT_OVERLAY_OFFSET_X);
    assert.equal(normalizeUnitOverlayOffsetY(bad), UNIT_OVERLAY_OFFSET_Y);
  }
  assert.equal(normalizeUnitOverlayOffsetY('250.6'), 251);
});

test('字号：显式填值优先、非法回落 22，超长文本默认字号仍自动缩字', () => {
  const explicit = resolveTitleLayout({
    ...BASE,
    unitOverlay: '单位：人',
    unitOverlayFontSize: '48',
  }).unitOverlay;
  assert.equal(explicit.fontSize, 48);

  assert.equal(normalizeUnitOverlayFontSize(''), UNIT_OVERLAY_BASE_FONT);
  assert.equal(normalizeUnitOverlayFontSize('abc'), UNIT_OVERLAY_BASE_FONT);
  assert.equal(normalizeUnitOverlayFontSize('4'), 8);
  assert.equal(normalizeUnitOverlayFontSize('9999'), 200);

  const long = '单位：' + 'คนต่อตารางกิโลเมตร'.repeat(30);
  const auto = resolveTitleLayout({...BASE, unitOverlay: long}).unitOverlay;
  assert.ok(auto.fontSize < UNIT_OVERLAY_BASE_FONT, '默认字号下超长应自动缩小');
  const forced = resolveTitleLayout({
    ...BASE,
    unitOverlay: long,
    unitOverlayFontSize: '60',
  }).unitOverlay;
  assert.equal(forced.fontSize, 60, '显式字号不应被自动缩字压回');
});

test('附言全空时单位从条带底起算（间距不计入），仍能独立显示', () => {
  const layout = resolveTitleLayout({
    titleLines: {head: '', core: '', sub: ''},
    postscript: ['', '', ''],
    unitOverlay: '单位：人',
  });
  assert.equal(layout.totalHeight, 0);
  assert.equal(layout.bandHeight, 0);
  assert.ok(layout.unitOverlay, '标题附言全空也不能把单位一起丢掉');
  assert.equal(layout.unitOverlay.topFromBand, UNIT_OVERLAY_OFFSET_Y);
});

test('静态同源断言：预览 / 成片 / 服务端 / 类型都接同一份 unitOverlay', () => {
  const render = read('src/video/ThailandRankingVideo.tsx');
  assert.ok(render.includes('project.unitOverlay'));
  assert.ok(render.includes('titleLayout.unitOverlay.topFromBand'));
  assert.ok(render.includes('opacity: intro * titleOpacity'));
  assert.ok(
    render.includes('titleLayout.totalHeight > 0 || titleLayout.unitOverlay'),
    'header 渲染条件必须兼容「只有单位有值」',
  );

  const page = read('public/index.html');
  assert.ok(page.includes('id="unitOverlay"'));
  assert.ok(page.includes('id="unitOverlayOffsetY"'));
  assert.ok(page.includes('unit.topFromBand'));
  assert.ok(page.includes('unit.right'));
  assert.ok(page.includes('hasUnit'));
  assert.ok(page.includes('unitOverlayOffsetY: $("#unitOverlayOffsetY").value'));

  const server = read('scripts/web-server.mjs');
  assert.ok(server.includes('unitOverlay: body.unitOverlay'));
  assert.ok(server.includes('normalizeUnitOverlayText(body.unitOverlay)'));
  assert.ok(server.includes('normalizeUnitOverlayOffsetY(body.unitOverlayOffsetY)'));
  assert.ok(server.includes('unitOverlayOffsetY: titleLayoutModule'));

  const types = read('src/types.ts');
  assert.ok(types.includes('unitOverlay?: string'));
  assert.ok(types.includes('unitOverlayOffsetY?: number | string'));
});
