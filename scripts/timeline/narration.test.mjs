/**
 * 旁白拆分：点亮时刻的精度全靠它。
 *
 * 一条硬约束：拆分点必须**量在真实旁白文本里**（引擎实际念的那句），而不是
 * 按固定比例估——否则「名次念完、府名开口」的那一帧就会漂。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {
  alignScriptLines,
  buildRankingLine,
  buildRankingNarration,
  reorderScriptLines,
  splitScriptLines,
  splitSpokenLine,
} from '../../src/timeline/narration.ts';

const roiEt = {rank: 3, provinceId: 'TH-45', provinceEn: 'Roi Et', provinceTh: 'ร้อยเอ็ด', value: 5600};

test('泰文真实文案：切在府名上，两段正好拼回整行', () => {
  const line = 'อันดับ 3 ร้อยเอ็ด (Roi Et) มีค่า 5,600';
  const parts = splitSpokenLine(line, roiEt);

  assert.deepEqual(parts, [
    {part: 'rank', text: 'อันดับ 3 '},
    {part: 'name', text: 'ร้อยเอ็ด (Roi Et) มีค่า 5,600'},
  ]);
  // 拼接等于原文：时间轴按字符长度分配时长，必须严格铺满整行。
  assert.equal(parts.map((part) => part.text).join(''), line);
  // 府名段以府名开头，所以它一开始念就是府被念到的瞬间。
  assert.ok(parts[1].text.startsWith('ร้อยเอ็ด'));
});

test('生成的英文模板行同样切在府名上', () => {
  const line = buildRankingLine(roiEt);
  assert.equal(line, 'Rank 3: ร้อยเอ็ด, 5,600');

  const parts = splitSpokenLine(line, roiEt);
  assert.deepEqual(parts, [
    {part: 'rank', text: 'Rank 3: '},
    {part: 'name', text: 'ร้อยเอ็ด, 5,600'},
  ]);
  assert.equal(parts.map((part) => part.text).join(''), line);
});

test('数值最多 7 位小数：0.1234567 不被截成 0.123，整数仍带千分位', () => {
  const chiangMai = {rank: 4, provinceEn: 'Chiang Mai', provinceTh: 'เชียงใหม่'};
  assert.equal(buildRankingLine({...chiangMai, value: 0.1234567}),
    'Rank 4: เชียงใหม่, 0.1234567');
  assert.equal(buildRankingLine({...chiangMai, value: 1797293.1234567}),
    'Rank 4: เชียงใหม่, 1,797,293.1234567');
  assert.equal(buildRankingLine({...chiangMai, value: 1.23456789}),
    'Rank 4: เชียงใหม่, 1.2345679', '超过 7 位按 Intl 四舍五入');
  assert.equal(buildRankingLine(roiEt), 'Rank 3: ร้อยเอ็ด, 5,600', '旧整数数据不变');
});

test('文案里没有府名：退到「名次数字之后」切，仍然铺满整行', () => {
  const parts = splitSpokenLine('อันดับ 3 จังหวัดชายแดนใต้', roiEt);
  assert.deepEqual(parts, [
    {part: 'rank', text: 'อันดับ 3 '},
    {part: 'name', text: 'จังหวัดชายแดนใต้'},
  ]);

  // 数字后面没有空格也认（泰文里名次和府名常常直接连着写）。
  const tight = splitSpokenLine('อันดับ 3ร้อยเอ็ด', {rank: 3, provinceEn: 'Roi Et'});
  assert.deepEqual(tight, [
    {part: 'rank', text: 'อันดับ 3'},
    {part: 'name', text: 'ร้อยเอ็ด'},
  ]);
  assert.equal(tight.map((part) => part.text).join(''), 'อันดับ 3ร้อยเอ็ด');
});

test('切不出两段的行返回 null（调用方保留整行，绝不造空段）', () => {
  assert.equal(splitSpokenLine('', roiEt), null);
  assert.equal(splitSpokenLine('   ', roiEt), null);
  assert.equal(splitSpokenLine('ร้อยเอ็ด', roiEt), null, '整行就是府名时切不出名次段');
  assert.equal(splitSpokenLine('อันดับ 3 ', roiEt), null, '名次后没有内容');
});

test('文案行拆分：按空行分块，数量对得上才采信真实文案', () => {
  const script = [
    'สวัสดีครับ',
    'อันดับ 3 ร้อยเอ็ด (Roi Et) มีค่า 5,600',
    'อันดับ 2 เชียงใหม่ (Chiang Mai) มีค่า 9,800',
    'อันดับ 1 กรุงเทพมหานคร (Bangkok) มีค่า 12,500',
  ].join('\n\n');

  assert.deepEqual(splitScriptLines(script), [
    'สวัสดีครับ',
    'อันดับ 3 ร้อยเอ็ด (Roi Et) มีค่า 5,600',
    'อันดับ 2 เชียงใหม่ (Chiang Mai) มีค่า 9,800',
    'อันดับ 1 กรุงเทพมหานคร (Bangkok) มีค่า 12,500',
  ]);
  assert.equal(alignScriptLines(script, 4)?.length, 4);
  // CRLF 与多余空行不影响。
  assert.equal(alignScriptLines(script.replace(/\n\n/g, '\r\n\r\n\r\n'), 4)?.length, 4);
  // 行数对不上（用户手改过文案）→ 整份忽略，退回生成的文案行。
  assert.equal(alignScriptLines(script, 5), null);
  assert.equal(alignScriptLines('', 1), null);
  assert.equal(alignScriptLines(undefined, 1), null);
});

test('buildRankingNarration：有真实行就用真实行，没有就用生成行，且永远两段非空', () => {
  const real = buildRankingNarration(roiEt, 'อันดับ 3 ร้อยเอ็ด (Roi Et) มีค่า 5,600');
  assert.equal(real.text, 'อันดับ 3 ร้อยเอ็ด (Roi Et) มีค่า 5,600');
  assert.deepEqual(real.parts.map((part) => part.part), ['rank', 'name']);

  const generated = buildRankingNarration(roiEt);
  assert.equal(generated.text, buildRankingLine(roiEt));
  assert.deepEqual(generated.parts, [
    {part: 'rank', text: 'Rank 3: '},
    {part: 'name', text: 'ร้อยเอ็ด, 5,600'},
  ]);

  // 拿到的行不可拆分（整行就是府名）→ 用生成行，而不是产出空段。
  const unusable = buildRankingNarration(roiEt, 'ร้อยเอ็ด');
  assert.equal(unusable.text, buildRankingLine(roiEt));
  assert.equal(unusable.parts.map((part) => part.text).join(''), unusable.text);

  // 所有情况下 parts 都必须铺满 text，时间轴才能按长度分配时长。
  [real, generated, unusable].forEach(({text, parts}) => {
    assert.equal(parts.map((part) => part.text).join(''), text);
    parts.forEach((part) => assert.ok(part.text.length > 0));
  });
});

/* -------------------------------------------------------------------------- *
 * 府名只念一次：三处解说词模板都不再附括号英文名（2026-12-03）
 * -------------------------------------------------------------------------- */
test('解说词只念泰文府名：生成行与三处模板同源，不再附英文括号名', () => {
  const line = buildRankingLine(roiEt);
  assert.equal(line, 'Rank 3: ร้อยเอ็ด, 5,600');
  assert.ok(!line.includes('Roi Et'), '生成行不再含英文名');
  assert.ok(!line.includes('('), '生成行不再含括号英文名');
  assert.ok(line.includes('ร้อยเอ็ด'),
    '泰文府名仍在，splitSpokenLine 才能切在府名上');
  // 切点仍落在泰文府名上，时间轴的「名字段起点」不会漂移。
  assert.deepEqual(splitSpokenLine(line, roiEt), [
    {part: 'rank', text: 'Rank 3: '},
    {part: 'name', text: 'ร้อยเอ็ด, 5,600'},
  ]);

  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'scripts', 'web-server.mjs'), 'utf8');
  const module = fs.readFileSync(
    path.join(root, 'src', 'timeline', 'narration.ts'), 'utf8',
  );
  for (const [name, source] of [
    ['网页 narration()', html],
    ['服务端 fallback', server],
    ['共享模块 buildRankingLine', module],
  ]) {
    assert.ok(!/\(\$\{ranking\.provinceEn\}\)/.test(source),
      `${name} 不再把英文名写进旁白`);
  }
  assert.ok(/const narration = \(ranking\) =>/.test(html) &&
    /ranking\.provinceTh \|\| ranking\.provinceEn/.test(html),
    '网页解说词仍用泰文府名（英文名留给画面「显示列」）');
});

/* -------------------------------------------------------------------------- *
 * 文案顺序：网页表格是升序，视频倒数揭晓；按位置硬贴会整体镜像错位
 * （念「第 1 名 Bangkok」时画面点亮的是最后一名）。
 * -------------------------------------------------------------------------- */

const countdownRows = [
  {rank: 1, provinceEn: 'Bangkok', provinceTh: 'กรุงเทพมหานคร', value: 1250},
  {rank: 2, provinceEn: 'Chon Buri', provinceTh: 'ชลบุรี', value: 980},
  {rank: 3, provinceEn: 'Chiang Mai', provinceTh: 'เชียงใหม่', value: 850},
];
// 模拟用户手写/粘贴的旧文案：数值也按 7 位小数口径格式化，避免这里残留
// 不带 options 的裸 toLocaleString()（默认只留 3 位）。
const countdownLine = (r) =>
  `อันดับ ${r.rank} ${r.provinceTh} (${r.provinceEn}) มีค่า ${r.value.toLocaleString('en-US', {maximumFractionDigits: 7})}`;
const revealOrder = [...countdownRows].sort((a, b) => b.rank - a.rank);
const OPENING = '开场白';
const CLOSING = '结束语';
const wrap = (middle) => [OPENING, ...middle, CLOSING].join('\n\n');

test('升序文案重排为倒数揭晓顺序：开场白 / 结束语不动，每行与画面府名对应', () => {
  const result = reorderScriptLines(
    wrap(countdownRows.map(countdownLine)),
    countdownRows,
    OPENING,
    CLOSING,
  );
  assert.equal(result?.reordered, true);
  const lines = splitScriptLines(result.text);
  assert.equal(lines.length, 5);
  assert.equal(lines[0], OPENING);
  assert.equal(lines[4], CLOSING);
  lines.slice(1, 4).forEach((text, index) => {
    const datum = revealOrder[index];
    assert.equal(text, countdownLine(datum), `第 ${index + 1} 段对应 ${datum.provinceEn}`);
    // 服务端会对这一行切分，府名段必须真的以该府泰文名开头。
    assert.ok(splitSpokenLine(text, datum)[1].text.startsWith(datum.provinceTh));
  });
});

test('已经是倒数顺序的文案一个字都不改', () => {
  const text = wrap(revealOrder.map(countdownLine));
  const result = reorderScriptLines(text, countdownRows, OPENING, CLOSING);
  assert.equal(result?.reordered, false);
  assert.equal(result.text, text);
});

test('打乱顺序也能按府名归位', () => {
  const shuffled = wrap([
    countdownLine(countdownRows[2]),
    countdownLine(countdownRows[0]),
    countdownLine(countdownRows[1]),
  ]);
  const result = reorderScriptLines(shuffled, countdownRows, OPENING, CLOSING);
  assert.equal(result?.reordered, true);
  assert.deepEqual(
    splitScriptLines(result.text).slice(1, 4),
    revealOrder.map(countdownLine),
  );
});

test('行里没有府名时退回行内名次数字', () => {
  const numbered = wrap([
    'อันดับ 1 จังหวัด ก',
    'อันดับ 2 จังหวัด ข',
    'อันดับ 3 จังหวัด ค',
  ]);
  const result = reorderScriptLines(numbered, countdownRows, OPENING, CLOSING);
  assert.equal(result?.reordered, true);
  assert.deepEqual(splitScriptLines(result.text).slice(1, 4), [
    'อันดับ 3 จังหวัด ค',
    'อันดับ 2 จังหวัด ข',
    'อันดับ 1 จังหวัด ก',
  ]);
});

test('行数不符 / 有行认不出归属时不重排，原文案保持不动', () => {
  const ascending = wrap(countdownRows.map(countdownLine));
  assert.equal(reorderScriptLines(ascending, countdownRows, '', CLOSING), null, '多一段开场白');
  assert.equal(reorderScriptLines(ascending, countdownRows, OPENING, ''), null, '缺结束语');
  const unrecognizable = wrap([
    countdownLine(countdownRows[0]),
    '这一府的数据很亮眼',
    countdownLine(countdownRows[2]),
  ]);
  assert.equal(reorderScriptLines(unrecognizable, countdownRows, OPENING, CLOSING), null);
  assert.equal(reorderScriptLines('', countdownRows, OPENING, CLOSING), null);
});
