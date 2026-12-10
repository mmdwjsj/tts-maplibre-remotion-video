import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import {listProvinces} from '../../src/data/provinceAudit.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const geojson = JSON.parse(
  fs.readFileSync(path.join(root, 'src', 'data', 'thailand-provinces.geo.json'), 'utf8'),
);
const server = fs.readFileSync(path.join(root, 'scripts', 'web-server.mjs'), 'utf8');

/** 与页面 loadProvinceTable 一样，只保留预览响应里的 id / en / th 三列。 */
const provinceRows = listProvinces(geojson).map(({id, en, th}) => ({id, en, th}));
const provinceById = new Map(provinceRows.map((province) => [province.id, province]));

const blockBetween = (start, end) => {
  const from = html.indexOf(start);
  const to = html.indexOf(end);
  assert.ok(from >= 0 && to > from, `${start} … ${end} 标记必须成对存在`);
  return html.slice(from + start.length, to);
};

// 用真实页面源码执行，而不是在测试里复刻一份实现。
const pure = blockBetween(
  '/* PROVINCE_FILTER_PURE_START */',
  '/* PROVINCE_FILTER_PURE_END */',
);
const options = blockBetween(
  '/* PROVINCE_FILTER_OPTIONS_START */',
  '/* PROVINCE_FILTER_OPTIONS_END */',
);
const escapeHtml = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]);
const provinceLabel = (province) =>
  [province.id, province.en, province.th].filter(Boolean).join(' · ');
const provinceOptionHtml = (province) =>
  `<option value="${escapeHtml(province.id)}">${escapeHtml(provinceLabel(province))}</option>`;

const {provinceFuzzyMatch, setProvinceOptions} = new Function(
  'provinceRows',
  'provinceById',
  'provinceOptionHtml',
  'escapeHtml',
  'provinceLabel',
  `${pure}\n${options}\nreturn {provinceFuzzyMatch, setProvinceOptions};`,
)(provinceRows, provinceById, provinceOptionHtml, escapeHtml, provinceLabel);

const makeSelect = (value = '', extraId = '') => ({
  value,
  dataset: {extraId},
  innerHTML: '',
});
const optionCount = (markup) => (markup.match(/<option/g) || []).length;

test('府表是 77 条，且三列都来自一次性返回的本地数据', () => {
  assert.equal(provinceRows.length, 77);
  const chiangMai = provinceById.get('TH-50');
  assert.equal(chiangMai.en, 'Chiang Mai');
  assert.ok(chiangMai.th.includes('เชียงใหม่'));
  assert.match(server, /provinces:\s*\n?\s*provinceAuditModule/);
});

test('模糊匹配：ID、连写、大小写、英文名、泰文名、多词 AND', () => {
  const chiangMai = provinceById.get('TH-50');
  for (const query of [
    'TH-50',
    'th50',
    'th-50',
    '50',
    'chiang',
    'CHIANG',
    'chiangmai',
    'Chiang Mai',
    '50 chiang',
    'TH 50',
    'เชียงใหม่',
    'เชียง',
  ]) {
    assert.equal(
      provinceFuzzyMatch(chiangMai, query),
      true,
      `「${query}」应命中 TH-50`,
    );
  }
  assert.equal(provinceFuzzyMatch(chiangMai, 'chiang phuket'), false);
  assert.equal(provinceFuzzyMatch(chiangMai, 'TH-96'), false);
  assert.equal(provinceFuzzyMatch(provinceById.get('TH-96'), 'narathiwat'), true);
  // 空关键词 = 不过滤，全部保留。
  assert.equal(provinceRows.every((p) => provinceFuzzyMatch(p, '   ')), true);
  // 歧义词应命中多条，Enter 才不会误选唯一项。
  assert.ok(
    provinceRows.filter((p) => provinceFuzzyMatch(p, 'samut')).length > 1,
  );
  assert.ok(provinceRows.filter((p) => provinceFuzzyMatch(p, 'นคร')).length > 1);
  // 数据源里没有中文府名，如实记录当前边界。
  assert.equal(provinceFuzzyMatch(chiangMai, '清迈'), false);
});

test('过滤 option：空关键词恢复完整 77 项且顺序不变', () => {
  const select = makeSelect('TH-50');
  const matches = setProvinceOptions(select, '');
  assert.equal(matches.length, 77);
  assert.equal(optionCount(select.innerHTML), 78); // 含「请选择府 ID」
  assert.ok(select.innerHTML.indexOf('value="TH-10"') < select.innerHTML.indexOf('value="TH-11"'));
  assert.equal(select.value, 'TH-50');
});

test('过滤 option：只剩匹配项，当前值与边界外 id 永远固定保留', () => {
  const select = makeSelect('TH-11');
  const matches = setProvinceOptions(select, 'chiangmai');
  assert.equal(matches.length, 1);
  assert.equal(matches[0].id, 'TH-50');
  assert.match(select.innerHTML, /value="TH-50"/);
  assert.match(select.innerHTML, /value="TH-11"/); // 当前值不被过滤掉
  assert.doesNotMatch(select.innerHTML, /value="TH-96"/);
  assert.equal(select.value, 'TH-11'); // 过滤本身绝不改动数据

  const unknown = makeSelect('TH-XX', 'TH-XX');
  setProvinceOptions(unknown, 'chiangmai');
  assert.match(unknown.innerHTML, /TH-XX（边界数据里没有这个 id）/);
  assert.equal(unknown.value, 'TH-XX');
  setProvinceOptions(unknown, '');
  assert.match(unknown.innerHTML, /TH-XX（边界数据里没有这个 id）/);
  assert.equal(optionCount(unknown.innerHTML), 79);
});

test('过滤 option：无匹配时给出提示且不选中任何新府', () => {
  const select = makeSelect('TH-50');
  const matches = setProvinceOptions(select, 'zzzz-not-a-province');
  assert.equal(matches.length, 0);
  assert.match(select.innerHTML, /没有匹配的府/);
  assert.equal(select.value, 'TH-50');
  assert.equal(optionCount(select.innerHTML), 3); // 占位 + 当前值 + 提示
});

test('页面接线：搜索框、键盘操作与既有联动/审计标记', () => {
  assert.match(html, /\.province-id-cell\s*\{/);
  assert.match(html, /td input\.province-filter\s*\{/);
  assert.match(html, /filter\.className = "province-filter"/);
  assert.match(html, /filter\.addEventListener\("input"/);
  assert.match(html, /filter\.addEventListener\("keydown"/);
  assert.match(html, /event\.key === "Escape"/);
  assert.match(html, /select\.dispatchEvent\(new Event\("change"/);
  assert.match(html, /setProvinceOptions\(select, ""\)/);
  assert.match(html, /wrapper\.append\(filter, select\)/);
  // 三列联动与数据校验仍指向真正的 select，搜索框只是 UI 过滤器。
  assert.match(html, /controls\.provinceId = select/);
  assert.match(html, /rowIdInputs\.push\(\{ index, input: controls\.provinceId \}\)/);
  assert.match(html, /const loadProvinceTable = \(provinces\)/);
  assert.match(html, /模糊筛选下拉/);
  // 纯前端：匹配与过滤代码里没有请求，也没有写 ranking。
  assert.doesNotMatch(pure, /fetch\(|XMLHttpRequest|ranking/);
  assert.doesNotMatch(options, /fetch\(|XMLHttpRequest|ranking/);
});
