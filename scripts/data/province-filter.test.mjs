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
const render = blockBetween(
  '/* PROVINCE_COMBO_RENDER_START */',
  '/* PROVINCE_COMBO_RENDER_END */',
);
const shared = blockBetween(
  '/* PROVINCE_COMBO_SHARED_START */',
  '/* PROVINCE_COMBO_SHARED_END */',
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
const fakeMenu = {innerHTML: ''};

const {
  provinceFuzzyMatch,
  provinceComboMatches,
  renderComboMenu,
  provinceZhLabel,
  PROVINCE_ZH_NAMES,
} = new Function(
  'provinceRows',
  'provinceComboMenu',
  'escapeHtml',
  'provinceLabel',
  `${pure}\n${render}\nreturn {provinceFuzzyMatch, provinceComboMatches, renderComboMenu, provinceZhLabel, PROVINCE_ZH_NAMES};`,
)(provinceRows, fakeMenu, escapeHtml, provinceLabel);

const makeCombo = (value = 'TH-50') => ({
  select: {value},
  matches: [],
  activeIndex: -1,
});
const itemCount = (markup) => (markup.match(/data-combo-index=/g) || []).length;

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
  assert.equal(provinceRows.every((p) => provinceFuzzyMatch(p, '   ')), true);
  assert.ok(provinceRows.filter((p) => provinceFuzzyMatch(p, 'samut')).length > 1);
  assert.ok(provinceRows.filter((p) => provinceFuzzyMatch(p, 'นคร')).length > 1);
  // 中文名按 id 关联到前端常量表，府表本身仍是三列。
  assert.equal(provinceFuzzyMatch(chiangMai, '清迈'), true);
  assert.equal(JSON.stringify(chiangMai).includes('清迈'), false);
});

test('中文府名：规范译名、惯用别名、常见异写都能命中', () => {
  const cases = [
    ['清迈', 'TH-50'], ['清迈府', 'TH-50'], ['清莱', 'TH-57'],
    ['曼谷', 'TH-10'], ['恭贴玛哈纳空', 'TH-10'],
    ['夜功', 'TH-75'], ['沙没颂堪', 'TH-75'],
    ['呵叻', 'TH-30'], ['那空叻差是玛', 'TH-30'],
    ['龙仔厝', 'TH-74'], ['北碧', 'TH-71'], ['北榄', 'TH-11'],
    ['普吉', 'TH-83'], ['罗勇', 'TH-21'], ['春武里', 'TH-20'],
    ['那空那育', 'TH-26'], ['孔敬', 'TH-40'], ['宋卡', 'TH-90'],
    ['华富里', 'TH-16'], ['大城', 'TH-14'], ['素可泰', 'TH-64'],
    ['甲米', 'TH-81'], ['素叻塔尼', 'TH-84'], ['陶公', 'TH-96'],
  ];
  for (const [query, id] of cases) {
    const hits = provinceRows.filter((p) => provinceFuzzyMatch(p, query));
    assert.ok(hits.some((p) => p.id === id), `「${query}」应命中 ${id}`);
  }
  assert.deepEqual(
    provinceRows.filter((p) => provinceFuzzyMatch(p, '清迈')).map((p) => p.id),
    ['TH-50'],
  );
  assert.equal(provinceFuzzyMatch(provinceById.get('TH-50'), '夜功'), false);
  assert.equal(provinceFuzzyMatch(provinceById.get('TH-50'), '清迈 phuket'), false);
  // 中文参与多词 AND：中文 + ID 同时命中才算命中。
  assert.equal(provinceFuzzyMatch(provinceById.get('TH-50'), '清迈 th50'), true);
  assert.equal(provinceFuzzyMatch(provinceById.get('TH-50'), '清迈 th96'), false);
});

test('中文名常量表：77 条一一对应、主名不重复、不写回府表', () => {
  assert.equal(Object.keys(PROVINCE_ZH_NAMES).length, 77);
  for (const province of provinceRows) {
    const names = PROVINCE_ZH_NAMES[province.id];
    assert.ok(Array.isArray(names) && names.length, `${province.id} 缺中文名`);
    assert.ok(
      names.every((name) => typeof name === 'string' && /[\u4e00-\u9fa5]/.test(name)),
      `${province.id} 中文名含空值或非中文`,
    );
    assert.ok(provinceZhLabel(province).includes(names[0]));
    assert.ok(Object.keys(province).every((key) => ['id', 'en', 'th'].includes(key)));
  }
  const primary = provinceRows.map((p) => PROVINCE_ZH_NAMES[p.id][0]);
  assert.equal(new Set(primary).size, 77, '规范主名不应重复');
  // 只差一个「府」字的异写不该显示成「清迈府（清迈）」。
  assert.equal(provinceZhLabel(provinceById.get('TH-50')), '清迈府');
  assert.equal(provinceZhLabel(provinceById.get('TH-75')), '沙没颂堪府（夜功府）');
  // 中文名是纯前端常量，后端与府表数据里都不出现。
  assert.doesNotMatch(server, /PROVINCE_ZH_NAMES|清迈/);
});

test('候选列表：空关键词恢复完整 77 条且顺序不变，过滤只留命中项', () => {
  const all = provinceComboMatches(provinceRows, '');
  assert.equal(all.length, 77);
  assert.equal(all[0].id, 'TH-10');
  assert.equal(all.filter((p) => p.id === 'TH-50').length, 1);

  const one = provinceComboMatches(provinceRows, 'chiangmai');
  assert.deepEqual(one.map((p) => p.id), ['TH-50']);
  assert.ok(provinceComboMatches(provinceRows, 'samut').length > 1);
  assert.equal(provinceComboMatches(provinceRows, 'zzzz-not-a-province').length, 0);
});

test('下拉浮层：候选项、当前项高亮、清空入口、无匹配提示', () => {
  const combo = makeCombo('TH-50');
  renderComboMenu(combo, '');
  assert.equal(itemCount(fakeMenu.innerHTML), 77);
  assert.match(fakeMenu.innerHTML, /data-combo-clear="1"/);
  assert.match(fakeMenu.innerHTML, /TH-50 · Chiang Mai/);
  assert.match(fakeMenu.innerHTML, /class="province-combo-item active selected"/);
  assert.equal(combo.activeIndex, provinceRows.findIndex((p) => p.id === 'TH-50'));

  renderComboMenu(combo, 'chiangmai');
  assert.equal(combo.matches.length, 1);
  assert.equal(itemCount(fakeMenu.innerHTML), 1);
  assert.equal(combo.activeIndex, 0);
  assert.match(fakeMenu.innerHTML, /data-combo-index="0"/);

  renderComboMenu(combo, 'zzzz-not-a-province');
  assert.equal(combo.matches.length, 0);
  assert.equal(itemCount(fakeMenu.innerHTML), 0);
  assert.match(fakeMenu.innerHTML, /没有匹配的府/);
  assert.equal(combo.activeIndex, -1);
  assert.match(fakeMenu.innerHTML, /data-combo-clear="1"/);
});

test('候选浮层：中文名排在最前，原有候选文本与结构不变', () => {
  const combo = makeCombo('TH-50');
  renderComboMenu(combo, '清迈');
  assert.equal(combo.matches.length, 1);
  assert.equal(itemCount(fakeMenu.innerHTML), 1);
  assert.match(fakeMenu.innerHTML, /class="province-combo-zh">清迈府<\/span> · TH-50 · Chiang Mai/);
  assert.match(fakeMenu.innerHTML, /class="province-combo-item active selected"/);

  renderComboMenu(combo, '夜功');
  assert.equal(combo.matches.length, 1);
  assert.equal(combo.matches[0].id, 'TH-75');
  assert.match(fakeMenu.innerHTML, /沙没颂堪府（夜功府）/);
  assert.match(fakeMenu.innerHTML, /TH-75 · Samut Songkhram/);

  // 空关键词仍是完整 77 条，顺序不变。
  renderComboMenu(combo, '');
  assert.equal(itemCount(fakeMenu.innerHTML), 77);
  assert.equal(combo.matches[0].id, 'TH-10');
});

test('页面接线：搜索与下拉是同一个控件，不再有独立的第二个搜索框', () => {
  assert.doesNotMatch(html, /className = "province-filter"/);
  assert.doesNotMatch(html, /province-id-cell/);
  assert.doesNotMatch(html, /setProvinceOptions/);
  assert.match(html, /input\.className = "province-combo-input"/);
  assert.match(html, /td select\.province-id\s*\{\s*display:\s*none/);
  assert.match(html, /wrapper\.append\(input, select\)/);
  assert.match(html, /点此搜索府 ID \/ 名称/);
  assert.match(html, /可搜索下拉/);

  // 浮层挂在 body 上：表格容器有独立滚动条，放单元格里会被裁掉。
  assert.match(html, /document\.body\.appendChild\(provinceComboMenu\)/);
  assert.match(html, /\.province-combo-menu\s*\{[^}]*position: fixed/s);
  assert.match(html, /openProvinceCombo\(combo/);
  assert.match(html, /closeProvinceCombo\(\)/);
  assert.match(html, /moveComboHighlight\(combo/);
  assert.match(html, /chooseProvinceCombo\(combo/);
  // 滚动绝不能无条件收起下拉：这条接线是「滚轮一滚列表就没了」的根因。
  assert.doesNotMatch(html, /addEventListener\("scroll", closeProvinceCombo/);
  assert.match(html, /addEventListener\("scroll", repositionOpenCombo, true\)/);
  assert.match(html, /addEventListener\("resize", repositionOpenCombo\)/);
  assert.match(html, /overscroll-behavior: contain/);
  assert.match(html, /event\.key === "ArrowDown"/);
  assert.match(html, /event\.key === "Escape"/);
  assert.match(html, /event\.key === "Tab"/);
  assert.match(html, /event\.key !== "Enter"\) return/);
  assert.match(html, /select\.dispatchEvent\(new Event\("change"/);
});

test('联动与审计：隐藏 select 仍是值载体，可见控件承接提示与校验标记', () => {
  assert.match(html, /controls\.provinceId = select/);
  assert.match(html, /select\.comboMirror = input/);
  assert.match(html, /control\.comboMirror/); // setHint 镜像 warn
  assert.match(html, /controls\.provinceId\?\.comboMirror/); // 名称列联动回写显示
  assert.match(html, /idControl\.comboInput \?\? controls\.provinceId/);
  assert.match(html, /const loadProvinceTable = \(provinces\)/);
  // 纯前端：匹配、列表渲染与浮层代码都不发请求、不写 ranking。
  for (const block of [pure, render, shared]) {
    assert.doesNotMatch(block, /fetch\(|XMLHttpRequest|ranking/);
  }
});

test('滚动行为（真实 shared 代码 + 最小 DOM）：滚轮滚列表不收起、搜索词不丢', () => {
  const listeners = {document: {}, window: {}};
  const menuChild = {};
  const menu = {
    className: '', hidden: true, innerHTML: '', style: {},
    offsetHeight: 240, scrollTop: 0,
    setAttribute() {},
    addEventListener() {},
    querySelectorAll: () => [],
    querySelector: () => null,
    contains(node) { return node === menu || node === menuChild; },
  };
  const fakeDocument = {
    createElement: () => menu,
    body: {appendChild() {}},
    addEventListener(type, fn) { listeners.document[type] = fn; },
  };
  const fakeWindow = {
    innerWidth: 1400, innerHeight: 900,
    addEventListener(type, fn) { listeners.window[type] = fn; },
  };

  // 执行页面里真实的 shared 块，只把 document / window 换成最小替身。
  const {openProvinceCombo} = new Function(
    'document', 'window', 'provinceRows', 'provinceById', 'provinceLabel', 'escapeHtml',
    `${pure}\n${shared}\nreturn {openProvinceCombo};`,
  )(fakeDocument, fakeWindow, provinceRows, provinceById, provinceLabel, escapeHtml);

  const rect = {
    left: 100, right: 220, top: 300, bottom: 330,
    width: 120, height: 30, x: 100, y: 300,
  };
  const input = {
    value: '', placeholder: '',
    setAttribute() {},
    getBoundingClientRect: () => rect,
    contains: () => false,
  };
  const combo = {input, select: {value: 'TH-50'}, matches: [], activeIndex: -1, index: 0};

  openProvinceCombo(combo);
  assert.equal(menu.hidden, false, '打开后浮层必须可见');
  assert.equal(input.value, '', '重新点开要清掉上次搜索词');
  assert.equal(itemCount(menu.innerHTML), 77, '重新点开应恢复完整 77 项，方便改选别的府');

  input.value = '清迈';
  // 打字时输入框自身派发的 scroll（旧代码在这里就把下拉关了）。
  listeners.document.scroll({target: input});
  assert.equal(menu.hidden, false, '打字引发的 input scroll 不该收起下拉');
  assert.equal(input.value, '清迈', '搜索词不该被强制还原成选中府');

  // 滚轮浏览候选列表：浮层自身滚动 + ↑↓ 的 scrollIntoView 都走这里。
  listeners.document.scroll({target: menu});
  listeners.document.scroll({target: menuChild});
  assert.equal(menu.hidden, false, '滚动候选列表时下拉必须保持打开');
  assert.equal(input.value, '清迈');

  // 页面 / 表格滚动：不收起，只让 fixed 浮层跟随输入框重定位。
  rect.left = 140; rect.right = 260; rect.x = 140;
  listeners.document.scroll({target: fakeDocument});
  assert.equal(menu.hidden, false, '页面滚动不该收起下拉');
  assert.equal(menu.style.left, '140px', '浮层应重新定位到输入框下方');
  assert.equal(input.value, '清迈');

  // resize 同样只重定位。
  fakeWindow.innerWidth = 1200;
  listeners.window.resize();
  assert.equal(menu.hidden, false, '窗口变化不该收起下拉');

  // 只有输入框被滚出可视区才收起，避免浮层飘在空处。
  rect.top = -200; rect.bottom = -170;
  listeners.document.scroll({target: fakeDocument});
  assert.equal(menu.hidden, true, '锚点滚出视口才收起');
  assert.equal(input.value, provinceLabel(provinceById.get('TH-50')));
});
