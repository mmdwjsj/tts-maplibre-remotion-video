/**
 * 片尾整体图「不显示数值」（hideFinaleValues）单测 —— 2026-12-07。
 *
 * Run with: npm run test:finale-hide-values
 *
 * 需求：解说全部念完、镜头拉回整张泰国全图后，十个排名府的读数会一起回来
 * 停留到片尾。开关打开时那一段只保留「两位排名编号 + 府名」做定位，
 * 隐藏数值 / 单位共用的 `value` 一行；逐个解说段、开场、4 分运镜分区镜头、
 * TTS 播报、预览 SVG 都不受影响。
 *
 * 铁律：只在**画文字**时按行过滤，绝不改 `resolveLabelLayout` / `placeLabel`
 * 的行序列、基线、块高、锚点与落位 —— 编号与府名仍落在同一像素上，逐个
 * 解说段逐帧不变。这里既测纯函数，也用静态断言锁住四处接线。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {
  DEFAULT_HIDE_FINALE_VALUES,
  FINALE_HIDDEN_LINE_KEYS,
  normalizeHideFinaleValues,
  isLabelLineVisible,
  visibleLabelLines,
  resolveLabelLayout,
} from '../../src/video/layout/labelPlacement.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

/** 默认三行版面：rank / provinceTh / value。 */
const defaultLines = () => resolveLabelLayout(undefined, 1).lines;

test('规整：只认真布尔，缺省 / 非布尔一律回落 false（逐帧不变）', () => {
  assert.equal(DEFAULT_HIDE_FINALE_VALUES, false);
  assert.equal(normalizeHideFinaleValues(true), true);
  assert.equal(normalizeHideFinaleValues(false), false);
  // 字符串 / 数字 / null / undefined 都不当布尔，避免旧请求被误改。
  for (const raw of [undefined, null, '', 'true', 'false', '1', 0, 1, {}, []]) {
    assert.equal(normalizeHideFinaleValues(raw), false, `raw=${String(raw)}`);
  }
});

test('隐藏的行只有 value：数值与单位本就拼成同一行', () => {
  assert.deepEqual([...FINALE_HIDDEN_LINE_KEYS], ['value']);
});

test('isLabelLineVisible：仅片尾 + 开关打开时隐去 value 行', () => {
  const keys = ['rank', 'provinceEn', 'provinceTh', 'value'];
  // 逐个解说段（inFinale=false）：无论开关如何，四行都画。
  for (const hide of [false, true]) {
    for (const key of keys) {
      assert.equal(isLabelLineVisible(key, false, hide), true, `${key} hide=${hide}`);
    }
  }
  // 片尾 + 开关关闭：四行都画（旧效果）。
  for (const key of keys) {
    assert.equal(isLabelLineVisible(key, true, false), true, `${key}`);
  }
  // 片尾 + 开关打开：只隐去 value，编号与两个名字行保留。
  assert.equal(isLabelLineVisible('value', true, true), false);
  for (const key of ['rank', 'provinceEn', 'provinceTh']) {
    assert.equal(isLabelLineVisible(key, true, true), true, `${key}`);
  }
});

test('visibleLabelLines：默认三行在片尾去掉 value，保留原顺序与 baseline', () => {
  const lines = defaultLines();
  assert.deepEqual(lines.map((l) => l.key), ['rank', 'provinceTh', 'value']);

  const finale = visibleLabelLines(lines, true, true);
  assert.deepEqual(finale.map((l) => l.key), ['rank', 'provinceTh']);
  // 保留行是原对象引用：baseline / 字号 / textX / textY 全都不动 → 位置不跳。
  assert.equal(finale[0], lines[0]);
  assert.equal(finale[1], lines[1]);
  assert.deepEqual(
    finale.map((l) => l.baseline),
    lines.slice(0, 2).map((l) => l.baseline),
  );
});

test('visibleLabelLines：逐个解说段 / 开关关闭时原样返回同一数组（逐帧不变）', () => {
  const lines = defaultLines();
  assert.equal(visibleLabelLines(lines, false, true), lines);
  assert.equal(visibleLabelLines(lines, false, false), lines);
  assert.equal(visibleLabelLines(lines, true, false), lines);
});

test('visibleLabelLines：只勾英文名 + 数值时，片尾仍留编号与名字', () => {
  const lines = resolveLabelLayout(
    {provinceTh: false, provinceEn: true, value: true, unit: true},
    1,
  ).lines;
  assert.deepEqual(lines.map((l) => l.key), ['rank', 'provinceEn', 'value']);
  assert.deepEqual(
    visibleLabelLines(lines, true, true).map((l) => l.key),
    ['rank', 'provinceEn'],
  );
});

test('visibleLabelLines：只勾数值（无名字）时，片尾只剩编号行', () => {
  const lines = resolveLabelLayout(
    {provinceTh: false, provinceEn: false, value: true, unit: false},
    1,
  ).lines;
  assert.deepEqual(lines.map((l) => l.key), ['rank', 'value']);
  assert.deepEqual(
    visibleLabelLines(lines, true, true).map((l) => l.key),
    ['rank'],
  );
});

/* -------------------------------------------------------------------------- *
 * 静态接线断言：四处必须读同一份口径，避免预览 / 成片 / 页面分叉。
 * -------------------------------------------------------------------------- */

test('接线：渲染端 ThailandMap 用 visibleLabelLines，且只在片尾生效', () => {
  const src = read('src/video/components/ThailandMap.tsx');
  assert.match(src, /visibleLabelLines\(/);
  assert.match(src, /inFinale/);
  assert.match(src, /normalizeHideFinaleValues\(project\.hideFinaleValues\)/);
  // 不能用 filter 重排 labelLayout / placements：这里只是把要画的行换一份。
  assert.match(src, /visibleLabelLines\(labelLayout\.lines, inFinale, hideFinaleValues\)/);
});

test('接线：types.ts 声明了 hideFinaleValues?: boolean', () => {
  assert.match(read('src/types.ts'), /hideFinaleValues\?: boolean/);
});

test('接线：页面有默认勾选的开关，且预览 / 生成请求都带上它', () => {
  const html = read('public/index.html');
  assert.match(html, /id="hideFinaleValues"/);
  // 默认勾选 = 片尾默认隐藏数值。
  assert.match(html, /id="hideFinaleValues" type="checkbox" checked/);
  assert.match(html, /const hideFinaleValuesState = \(\) => \(\{\s*hideFinaleValues: hideFinaleValuesInput\.checked,/);
  // 预览请求与生成 payload 各展开一次。
  const spreads = html.match(/\.\.\.hideFinaleValuesState\(\)/g) || [];
  assert.equal(spreads.length, 2, `expected 2 spreads, got ${spreads.length}`);
  // 取景信息提示行读的是服务端回显的规整值。
  assert.match(html, /payload\.hideFinaleValues === true/);
  assert.match(html, /"片尾读数"/);
});

test('接线：服务端两个 handler 都规整，并回显 / 写入 props / 写时间轴', () => {
  const server = read('scripts/web-server.mjs');
  const normalizers = server.match(/normalizeHideFinaleValues\(body\.hideFinaleValues\)/g) || [];
  assert.equal(normalizers.length, 2, '预览与生成各规整一次');
  // 预览响应回显（不改 labels / countryLabels）。
  assert.match(server, /hideFinaleValues,\s*\n\s*\/\/ 回显实际生效的读数字号倍率/);
  // render props 写入。
  assert.match(server, /hideFinaleValues,\s*\n\s*locale: "th"/);
  // 时间轴回查写入。
  assert.match(server, /hideFinaleValues,\s*\n\s*\/\/ 读数字号倍率：回查/);
});

test('接线：TTS 播报不动（hideFinaleValues 不出现在 narration.ts）', () => {
  const narration = read('src/timeline/narration.ts');
  assert.doesNotMatch(narration, /hideFinaleValues|visibleLabelLines/);
});
