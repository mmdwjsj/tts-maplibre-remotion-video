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
  normalizeUnitOverlayWrap,
  splitUnitOverlayLines,
  estimateTextEm,
  UNIT_OVERLAY_OFFSET_X,
  UNIT_OVERLAY_OFFSET_Y,
  UNIT_OVERLAY_BASE_FONT,
  UNIT_OVERLAY_WRAP_DEFAULT,
  TITLE_CANVAS_WIDTH,
  POSTSCRIPT_SIDE_PADDING,
  TITLE_COLORS,
  POSTSCRIPT_HALO_WIDTH,
} from '../../src/video/layout/titleLayout.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

/** 网页默认版面：标题只有核心行，附言只有第一行「数据来源」。 */
const BASE = {
  titleLines: {head: '', core: '', sub: ''},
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

test('换行开关规整：只有 wrap 才换行，缺省 / 非法回落 nowrap', () => {
  assert.equal(normalizeUnitOverlayWrap(undefined), UNIT_OVERLAY_WRAP_DEFAULT);
  assert.equal(normalizeUnitOverlayWrap('nowrap'), 'nowrap');
  assert.equal(normalizeUnitOverlayWrap('wrap'), 'wrap');
  assert.equal(normalizeUnitOverlayWrap(true), 'wrap');
  for (const bad of ['', 'Wrap', 'WRAP', 'abc', 1, 0, null, {}, []]) {
    assert.equal(normalizeUnitOverlayWrap(bad), 'nowrap', `bad=${String(bad)}`);
  }
});

test('切分：只认从左到右第一个分隔符，只切一刀，最多 2 行', () => {
  const text = '单位：人 / 数据来源：NSO';
  // 第一刀是「：」，之后的 / 和 ： 原样留在第 2 行，不再切也不删除。
  assert.deepEqual(splitUnitOverlayLines(text, 'wrap'), [
    '单位', '人 / 数据来源：NSO',
  ]);
  assert.deepEqual(splitUnitOverlayLines('单位:人／数据来源:NSO', 'wrap'), [
    '单位', '人／数据来源:NSO',
  ]);
  // 第一个分隔符 = 位置最靠前的那个，不一定是冒号。
  assert.deepEqual(splitUnitOverlayLines('单位   人\u3000数据来源', 'wrap'), [
    '单位', '人\u3000数据来源',
  ]);
  assert.deepEqual(splitUnitOverlayLines('单位 万元：人', 'wrap'), [
    '单位', '万元：人',
  ]);
  // 连续多个混合分隔符合并成一刀，不产生空行。
  assert.deepEqual(splitUnitOverlayLines('单位：：///  人', 'wrap'), ['单位', '人']);
  assert.deepEqual(splitUnitOverlayLines('单位：人', 'wrap'), ['单位', '人']);
  // 后面无论还有多少分隔符，永远只有 2 行。
  assert.deepEqual(splitUnitOverlayLines('A:B:C D/E-F...G…H', 'wrap'), [
    'A', 'B:C D/E-F...G…H',
  ]);
  // 不换行：整段原文就是一行，分隔符原样显示。
  assert.deepEqual(splitUnitOverlayLines(text, 'nowrap'), [text]);
  assert.deepEqual(splitUnitOverlayLines('', 'wrap'), []);
  assert.deepEqual(splitUnitOverlayLines('/// ：：   ', 'wrap'), []);
});

test('切分：新增 ... / … / - 分隔符，第一刀之后的内容原样保留', () => {
  assert.deepEqual(splitUnitOverlayLines('单位...人: 2024 / NSO', 'wrap'), [
    '单位', '人: 2024 / NSO',
  ]);
  assert.deepEqual(splitUnitOverlayLines('单位…人: 2024', 'wrap'), [
    '单位', '人: 2024',
  ]);
  assert.deepEqual(splitUnitOverlayLines('单位-人: 2024', 'wrap'), [
    '单位', '人: 2024',
  ]);
  // 单元后面带冒号也没关系：把显式分隔符放最前面，冒号就留在第二行。
  assert.deepEqual(splitUnitOverlayLines('单位-数据来源：NSO', 'wrap'), [
    '单位', '数据来源：NSO',
  ]);
  // 单个半角点不是分隔符，不能因此切行。
  assert.deepEqual(splitUnitOverlayLines('单位.人', 'wrap'), ['单位.人']);
  // 没有分隔符时仍是原文一行。
  assert.deepEqual(splitUnitOverlayLines('单位：人', 'nowrap'), ['单位：人']);
});

test('换行：多行右对齐，所有行右端贴 right，字号统一由最长行决定', () => {
  const text = '单位：人 / 数据来源：NSO';
  const layout = resolveTitleLayout({
    ...BASE, unitOverlay: text, unitOverlayWrap: 'wrap',
  });
  const u = layout.unitOverlay;
  assert.ok(u);
  assert.equal(u.wrap, 'wrap');
  assert.deepEqual(u.lines, ['单位', '人 / 数据来源：NSO']);
  assert.equal(u.lines.length, 2, '只切第一刀，最多 2 行');
  assert.equal(u.text, text);
  // 2026-12-06 第三轮：换行也改回右对齐，与不换行同一口径。
  assert.equal(u.textAnchor, 'end');
  assert.equal(u.anchorX, u.right);
  assert.equal(u.fontSize, UNIT_OVERLAY_BASE_FONT);
  assert.equal(u.blockHeight, u.lineHeight * u.lines.length);
  const longest = u.lines.reduce(
    (a, b) => (estimateTextEm(b) > estimateTextEm(a) ? b : a), '',
  );
  assert.equal(u.blockWidth, estimateTextEm(longest) * u.fontSize);
  assert.equal(u.topFromBand, layout.totalHeight + UNIT_OVERLAY_OFFSET_Y);
  // 「左右平移」仍作用于整块：right 与落笔锚点一起移动。
  const moved = resolveTitleLayout({
    ...BASE, unitOverlay: text, unitOverlayWrap: 'wrap',
    unitOverlayOffsetX: '-100',
  }).unitOverlay;
  assert.equal(moved.right, u.right - 100);
  assert.equal(moved.anchorX, u.anchorX - 100);
  // 显式字号不被自动缩字压回，多行字号仍统一。
  const forced = resolveTitleLayout({
    ...BASE, unitOverlay: text, unitOverlayWrap: 'wrap',
    unitOverlayFontSize: '48',
  }).unitOverlay;
  assert.equal(forced.fontSize, 48);
  assert.equal(forced.blockWidth, estimateTextEm(longest) * 48);
});

test('不换行分支：仍是单行右对齐，与 2026-12-06 第一轮逐帧一致', () => {
  const text = '单位：人 / 数据来源：NSO';
  const u = resolveTitleLayout({...BASE, unitOverlay: text}).unitOverlay;
  assert.ok(u);
  assert.equal(u.wrap, 'nowrap');
  assert.deepEqual(u.lines, [text]);
  assert.equal(u.text, text);
  assert.equal(u.textAnchor, 'end');
  assert.equal(u.anchorX, u.right);
  assert.equal(u.blockHeight, u.lineHeight);
  assert.equal(u.blockWidth, 0);
  assert.equal(u.right, TITLE_CANVAS_WIDTH - POSTSCRIPT_SIDE_PADDING);
  assert.equal(
    u.topFromBand,
    resolveTitleLayout(BASE).totalHeight + UNIT_OVERLAY_OFFSET_Y,
  );
});

test('文本全是分隔符时切不出行，整块不显示', () => {
  assert.equal(
    resolveTitleLayout({
      ...BASE, unitOverlay: '/// ：：   ', unitOverlayWrap: 'wrap',
    }).unitOverlay,
    null,
  );
});

test('静态同源断言：预览 / 成片 / 服务端 / 类型都接同一份 unitOverlay', () => {
  const render = read('src/video/ThailandRankingVideo.tsx');
  assert.ok(render.includes('project.unitOverlay'));
  assert.ok(render.includes('project.unitOverlayWrap'));
  assert.ok(render.includes('unit.topFromBand'));
  assert.ok(render.includes('unit.wrap === "wrap"'));
  assert.ok(render.includes('unit.blockHeight'));
  assert.ok(render.includes('unit.lines.map'));
  assert.ok(render.includes('opacity: intro * titleOpacity'));
  assert.ok(
    render.includes('titleLayout.totalHeight > 0 || titleLayout.unitOverlay'),
    'header 渲染条件必须兼容「只有单位有值」',
  );

  const page = read('public/index.html');
  assert.ok(page.includes('id="unitOverlay"'));
  assert.ok(page.includes('id="unitOverlayWrap"'));
  assert.ok(page.includes('id="unitOverlayOffsetY"'));
  assert.ok(page.includes('unit.topFromBand'));
  assert.ok(page.includes('unit.textAnchor === "start"'));
  assert.ok(page.includes('unit.anchorX'));
  assert.ok(page.includes('unit.lines.forEach'));
  assert.ok(page.includes('hasUnit'));
  assert.ok(page.includes('unitOverlayWrap: $("#unitOverlayWrap").value'));
  assert.ok(page.includes('unitOverlayOffsetY: $("#unitOverlayOffsetY").value'));

  const server = read('scripts/web-server.mjs');
  assert.ok(server.includes('unitOverlay: body.unitOverlay'));
  assert.ok(server.includes('unitOverlayWrap: body.unitOverlayWrap'));
  assert.ok(server.includes('normalizeUnitOverlayText(body.unitOverlay)'));
  assert.ok(server.includes('normalizeUnitOverlayWrap(body.unitOverlayWrap)'));
  assert.ok(server.includes('normalizeUnitOverlayOffsetY(body.unitOverlayOffsetY)'));
  assert.ok(server.includes('unitOverlayOffsetY: titleLayoutModule'));

  const types = read('src/types.ts');
  assert.ok(types.includes('unitOverlay?: string'));
  assert.ok(types.includes('unitOverlayWrap?:'));
  assert.ok(types.includes('unitOverlayOffsetY?: number | string'));
});
