/**
 * 时间轴的三条硬约束：
 *  1. 一行旁白拆成两段：名次（`อันดับ 3`）和府名，府名**一开口**就点亮该府；
 *  2. 名次播报期间画面保持上一个已揭晓的府；
 *  3. 标题只活到开场白说完为止。
 */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

import {
  buildTimeline,
  CAMERA_START_DELAY_SECONDS,
  CLOSING_HOLD_SECONDS,
  FINALE_PAUSE_SECONDS,
  closingDelaySeconds,
  finaleHoldSeconds,
  findRevealedSegmentIndex,
  resolveFinalHoldSeconds,
} from '../../src/timeline/buildTimeline.ts';

const FPS = 30;
// 起步帧跟随源码常量：改 `CAMERA_START_DELAY_SECONDS` 不用改这里。
const DELAY_FRAMES = Math.round(CAMERA_START_DELAY_SECONDS * FPS);

/**
 * 和 web-server 写进 props 的形状一致：开场白 + 3、2、1 名，每个名次两段。
 * 3 名：0.5s 名次 + 1.5s 府名；2 名：1s + 2s；1 名：0.5s + 1.5s。
 */
const project = (overrides = {}) => ({
  title: 'THAILAND PROVINCE RANKING',
  locale: 'th',
  fps: FPS,
  rankings: [
    {rank: 1, provinceId: 'TH-10', provinceEn: 'Bangkok', provinceTh: 'กรุงเทพมหานคร', value: 12500},
    {rank: 2, provinceId: 'TH-50', provinceEn: 'Chiang Mai', provinceTh: 'เชียงใหม่', value: 9800},
    {rank: 3, provinceId: 'TH-45', provinceEn: 'Roi Et', provinceTh: 'ร้อยเอ็ด', value: 8600},
  ],
  audioSegments: [
    {type: 'opening', duration: 1, gapAfter: 1},
    {type: 'ranking', rank: 3, part: 'rank', duration: 0.5, gapAfter: 0},
    {type: 'ranking', rank: 3, part: 'name', duration: 1.5, gapAfter: 1},
    {type: 'ranking', rank: 2, part: 'rank', duration: 1, gapAfter: 0},
    {type: 'ranking', rank: 2, part: 'name', duration: 2, gapAfter: 1},
    {type: 'ranking', rank: 1, part: 'rank', duration: 0.5, gapAfter: 0},
    {type: 'ranking', rank: 1, part: 'name', duration: 1.5, gapAfter: 0},
  ],
  ...overrides,
});

test('一行旁白拆成「名次 + 府名」两段，府名段与名次段共享同一个点亮时刻', () => {
  const timeline = buildTimeline(project());

  assert.deepEqual(
    timeline.segments.map((segment) => segment.part),
    ['opening', 'rank', 'name', 'rank', 'name', 'rank', 'name'],
  );

  // 开场白 1s(+1s 静音)，3 名 0.5+1.5，2 名 1+2，1 名 0.5+1.5。
  assert.deepEqual(
    timeline.segments.map((segment) => ({
      start: segment.start,
      duration: segment.duration,
      revealAt: segment.revealAt,
      end: segment.end,
    })),
    [
      {start: 0, duration: 30, revealAt: 30, end: 60},
      {start: 60, duration: 15, revealAt: 75, end: 75},
      {start: 75, duration: 45, revealAt: 75, end: 150},
      {start: 150, duration: 30, revealAt: 180, end: 180},
      {start: 180, duration: 60, revealAt: 180, end: 270},
      {start: 270, duration: 15, revealAt: 285, end: 285},
      {start: 285, duration: 45, revealAt: 285, end: 330},
    ],
  );

  // 每段都没有空隙：名次段结束的那一刻就是府名段开始的那一刻。
  timeline.segments.slice(1).forEach((segment, index) => {
    assert.equal(segment.start, timeline.segments[index].end);
  });

  // 只有府名段带 datum：名次播报期间没有可点亮的府。
  assert.deepEqual(
    timeline.segments.map((segment) => segment.datum?.rank),
    [undefined, undefined, 3, undefined, 2, undefined, 1],
  );

  // 播报顺序是最低名次优先，1 名最后亮。
  const nameSegments = timeline.segments.filter((segment) => segment.part === 'name');
  assert.deepEqual(nameSegments.map((segment) => segment.datum?.rank), [3, 2, 1]);
  // 每个府恰好一段府名旁白，不会重复点亮。
  assert.equal(new Set(nameSegments.map((segment) => segment.datum?.provinceId)).size, 3);
});

test('逐帧判定：名次一说完（府名开口）就点亮，并保持到下一个府名开口', () => {
  const {segments} = buildTimeline(project());

  // 开场白播报中（0..30 帧）什么都不亮。
  assert.equal(findRevealedSegmentIndex(segments, 0), -1);
  assert.equal(findRevealedSegmentIndex(segments, 29), -1);
  // 开场白说完（第 30 帧）仍没有府可亮，标题只由开场白决定。
  assert.equal(segments[findRevealedSegmentIndex(segments, 30)].datum, undefined);

  // 「อันดับ 3」播报期间（60..74 帧）还不亮……
  assert.equal(segments[findRevealedSegmentIndex(segments, 60)].datum, undefined);
  assert.equal(segments[findRevealedSegmentIndex(segments, 74)].datum, undefined);
  // ……第 75 帧名次刚说完、府名开口，3 号立刻点亮。
  assert.equal(segments[findRevealedSegmentIndex(segments, 75)].datum?.rank, 3);
  assert.equal(segments[findRevealedSegmentIndex(segments, 149)].datum?.rank, 3);

  // 「อันดับ 2」播报期间保持 3 号，府名一开口才切到 2 号。
  assert.equal(segments[findRevealedSegmentIndex(segments, 150)].datum?.rank, 3);
  assert.equal(segments[findRevealedSegmentIndex(segments, 179)].datum?.rank, 3);
  assert.equal(segments[findRevealedSegmentIndex(segments, 180)].datum?.rank, 2);

  // 「อันดับ 1」同理，之后一直亮到结尾，不会被清空。
  assert.equal(segments[findRevealedSegmentIndex(segments, 284)].datum?.rank, 2);
  assert.equal(segments[findRevealedSegmentIndex(segments, 285)].datum?.rank, 1);
  assert.equal(segments[findRevealedSegmentIndex(segments, 9999)].datum?.rank, 1);
});

test('标题在开场白说完后消失；没有开场白时不出来瞎猜', () => {
  const withOpening = buildTimeline(project());
  assert.equal(withOpening.titleEndFrames, 30);

  const withoutOpening = buildTimeline(
    project({
      audioSegments: [
        {type: 'ranking', rank: 3, part: 'rank', duration: 0.5, gapAfter: 0},
        {type: 'ranking', rank: 3, part: 'name', duration: 1.5, gapAfter: 1},
        {type: 'ranking', rank: 2, part: 'rank', duration: 1, gapAfter: 0},
        {type: 'ranking', rank: 2, part: 'name', duration: 2, gapAfter: 0},
      ],
    }),
  );
  assert.equal(withoutOpening.titleEndFrames, 0);
  // 没有开场白时第一段就是名次段，取景/高亮不受影响。
  assert.equal(withoutOpening.segments[0].part, 'rank');
  assert.equal(withoutOpening.segments[0].datum, undefined);
  assert.equal(withoutOpening.segments[1].datum?.rank, 3);
});

test('旧 props（没有 part，一行一段）：仍在整行说完时点亮，不会被误判成府名段', () => {
  const {segments} = buildTimeline(
    project({
      audioSegments: [
        {type: 'opening', duration: 1, gapAfter: 1},
        {type: 'ranking', rank: 3, duration: 2, gapAfter: 1},
        {type: 'ranking', rank: 2, duration: 3, gapAfter: 0},
      ],
    }),
  );

  assert.deepEqual(segments.map((segment) => segment.part), ['opening', 'line', 'line']);
  // line = 名次与府名同段，所以整行说完才亮。
  assert.deepEqual(
    segments.map((segment) => segment.revealAt),
    [30, 120, 240],
  );
  assert.equal(segments[findRevealedSegmentIndex(segments, 119)].datum, undefined);
  assert.equal(segments[findRevealedSegmentIndex(segments, 120)].datum?.rank, 3);
});

test('没有音频元数据时退回名义时长，同样按名次/府名两段切分', () => {
  const timeline = buildTimeline(
    project({
      audioSegments: undefined,
      introDuration: 0,
      finalHoldDuration: 0,
      rankings: [
        {rank: 1, provinceId: 'TH-10', provinceEn: 'Bangkok', provinceTh: 'กรุงเทพมหานคร', value: 1, narrationDuration: 2},
        {rank: 2, provinceId: 'TH-50', provinceEn: 'Chiang Mai', provinceTh: 'เชียงใหม่', value: 2, narrationDuration: 3},
      ],
    }),
  );

  // introDuration 0 → 标题不再靠静音片头。
  assert.equal(timeline.titleEndFrames, 0);
  assert.deepEqual(
    timeline.segments.map((segment) => segment.part),
    ['rank', 'name', 'rank', 'name'],
  );
  assert.deepEqual(
    timeline.segments.map((segment) => segment.datum?.rank),
    [undefined, 2, undefined, 1],
  );
  // 名次段占 20%，府名段拿到剩下的 80%：1.5s → 18 帧名次 + 72 帧府名。
  timeline.segments.forEach((segment) => {
    assert.ok(segment.duration > 0);
    assert.ok(segment.revealAt >= segment.start);
    assert.ok(segment.revealAt <= segment.end);
  });
  const name = timeline.segments[1];
  assert.equal(name.revealAt, name.start);
  assert.equal(name.duration, 72);
});

test('开场运镜：延迟起步（跟随常量），第一个名次念完就落位', () => {
  const timeline = buildTimeline(project());
  const opening = timeline.segments[0];
  const firstRank = timeline.segments[1];
  const firstName = timeline.segments[2];

  assert.equal(opening.part, 'opening');
  assert.equal(firstRank.part, 'rank');
  // 延迟帧起步；第一条名次的「อันดับ 3」说完（第 75 帧）落位。
  assert.deepEqual(timeline.camera, {start: DELAY_FRAMES, end: 75});
  assert.equal(timeline.camera.end, firstRank.revealAt);
  // 名次段后面的静音不算进窗口，落位早于府名开口 —— 第一个府点亮时镜头已经停住。
  assert.ok(timeline.camera.end <= firstName.revealAt);
  assert.equal(timeline.camera.end, firstName.start);
});

test('没有开场白时运镜照样成立：延迟起步、第一个名次说完落位', () => {
  const timeline = buildTimeline(
    project({
      audioSegments: [
        {type: 'ranking', rank: 3, part: 'rank', duration: 0.5, gapAfter: 0},
        {type: 'ranking', rank: 3, part: 'name', duration: 1.5, gapAfter: 1},
      ],
    }),
  );
  // 名次段只有 0.5s（15 帧），比延迟还短：起点被前移，保住最短行程（6 帧）。
  assert.deepEqual(timeline.camera, {start: 15 - 6, end: 15});
});

test('无音频兜底路径：同样的两个节拍，Studio 预览也能看到推进', () => {
  const timeline = buildTimeline(
    project({audioSegments: undefined, introDuration: 1.5, finalHoldDuration: 0}),
  );
  assert.equal(timeline.introFrames, 45);
  // 片头静音 45 帧后开始第一个名次（3.2s × 20% ≈ 19 帧）：延迟帧起步、64 帧落位。
  assert.deepEqual(timeline.camera, {start: Math.min(DELAY_FRAMES, 64 - 6), end: 64});
  assert.equal(timeline.camera.end, timeline.segments[0].revealAt);
});

test('同一份输入重复调用结果一致（缓存不改变语义）', () => {
  const input = project();
  const first = buildTimeline(input);
  const second = buildTimeline(input);
  assert.equal(first, second);
  assert.deepEqual(
    first.segments.map((segment) => segment.revealAt),
    second.segments.map((segment) => segment.revealAt),
  );
});

/* -------------------------------------------------------------------------- *
 * 片尾停留：完整榜单只在最后一句念完才凑齐，必须给够读数时间
 * -------------------------------------------------------------------------- */

test('片尾停留：5 个府给 4.5 秒，随府数增长并封顶 8 秒', () => {
  assert.equal(finaleHoldSeconds(5), 4.5);
  // 单调递增：府越多、榜单越密，需要看的时间越长。
  let previous = 0;
  for (const count of [1, 3, 5, 8, 12, 20]) {
    const seconds = finaleHoldSeconds(count);
    assert.ok(seconds > previous, `${count} 个府 (${seconds}s) 应比上一档更长`);
    previous = seconds;
  }
  // 封顶：府数再多也不会拖成没完没了的尾巴。
  assert.equal(finaleHoldSeconds(50), 8);
  // 非法输入退化成最短一档，不产生 NaN 时长。
  assert.ok(Number.isFinite(finaleHoldSeconds(0)));
  assert.ok(Number.isFinite(finaleHoldSeconds(Number.NaN)));
});

/* -------------------------------------------------------------------------- *
 * 片尾停留 × 结束语：解耦 gap，让「片尾全部展示」从 0 秒起独立生效
 * -------------------------------------------------------------------------- */

test('片尾停留：有结束语时不再被 gap 兜底，页面值从 0 起真实生效', () => {
  // 旧行为是 max(gap, finaleHold)：gap=2 时把值从 2 调到 0 完全没反应。
  assert.equal(resolveFinalHoldSeconds(0, 2, true), 0);
  assert.equal(resolveFinalHoldSeconds(0.5, 2, true), 0.5);
  assert.equal(resolveFinalHoldSeconds(1.5, 2, true), 1.5);
  // 调大同样生效。
  assert.equal(resolveFinalHoldSeconds(6.5, 2, true), 6.5);
  // 同一个 finaleHold，gap 怎么变都不该改变片尾停留。
  assert.equal(resolveFinalHoldSeconds(0.5, 10, true), 0.5);
});

test('片尾停留：无结束语时保留 max(gap, finaleHold) 兜底，逐帧不变', () => {
  assert.equal(resolveFinalHoldSeconds(0, 2, false), 2);
  assert.equal(resolveFinalHoldSeconds(0.5, 2, false), 2);
  assert.equal(resolveFinalHoldSeconds(3, 2, false), 3);
  assert.equal(resolveFinalHoldSeconds(0, 0, false), 0);
});

test('片尾停留：非法值不产生 NaN / 负时长', () => {
  for (const bad of [Number.NaN, undefined, null, -5, Infinity, 'x']) {
    const hold = resolveFinalHoldSeconds(bad, 2, true);
    assert.ok(Number.isFinite(hold) && hold >= 0, `非法 finaleHold 应回落到 0，收到 ${hold}`);
  }
  assert.equal(resolveFinalHoldSeconds(0.5, Number.NaN, false), 0.5);
});

test('结束语停顿：closingDelaySeconds 用的是解耦后的停留值', () => {
  const gap = 2;
  const hold = resolveFinalHoldSeconds(0.5, gap, true);
  // 0.6s 空拍 + 0.5s 展示 = 1.1s，不再是旧版的 2.6s。
  assert.equal(closingDelaySeconds(hold), 1.1);
  assert.equal(
    closingDelaySeconds(resolveFinalHoldSeconds(0, gap, true)),
    FINALE_PAUSE_SECONDS,
  );
  assert.equal(closingDelaySeconds(resolveFinalHoldSeconds(6.5, gap, true)), 7.1);
});

test('接线：服务端走共享函数，页面标注新语义', () => {
  const server = readFileSync(new URL('../../scripts/web-server.mjs', import.meta.url), 'utf8');
  assert.ok(
    /resolveFinalHoldSeconds\(finaleHold,\s*gap,\s*Boolean\(closing\)\)/.test(server),
    '服务端应把 closing 状态传给共享的 resolveFinalHoldSeconds',
  );
  assert.ok(
    /closing\s*\?\s*finaleHold\s*:\s*Math\.max\(gap,\s*finaleHold\)/.test(server),
    '模块加载失败时的回退也应区分有无结束语',
  );
  const page = readFileSync(new URL('../../public/index.html', import.meta.url), 'utf8');
  assert.ok(/不受解说间隔限制/.test(page));
  assert.ok(/id="finaleHold"[\s\S]{0,200}step="0\.1"/.test(page));
});

test('片尾停留：真的写进时间轴，末段是「全部读数一起展示」的窗口', () => {
  const withHold = buildTimeline(project({finalHoldDuration: finaleHoldSeconds(5)}));
  const noHold = buildTimeline(project({finalHoldDuration: 0}));
  const window = withHold.totalFrames - withHold.finalStart;
  assert.ok(
    window >= 4.5 * FPS - 1,
    `片尾完整榜单窗口 ${window} 帧应不少于 4.5 秒`,
  );
  // 停留是加在最后一段之后的，不会挤掉任何解说。
  assert.equal(withHold.finalStart, noHold.finalStart);
  assert.equal(withHold.segments.length, noHold.segments.length);
});

test('片尾节奏：最后一个读数淡出后先空一拍，完整榜单再回来', () => {
  const pauseFrames = Math.round(FINALE_PAUSE_SECONDS * FPS);
  const timeline = buildTimeline(project({finalHoldDuration: finaleHoldSeconds(5)}));

  // 终场入场点 = 最后一句结束 + 静默间隔，不能同一帧起跳（否则「啪一下没了
  // 又啪一下回来」）。
  assert.equal(timeline.finaleAt - timeline.finalStart, pauseFrames);
  assert.ok(pauseFrames >= 12, `空拍 ${pauseFrames} 帧太短，等于没有间隔`);

  // 空拍不吃读数时间：可见的完整榜单窗口 = 片尾总长 − 入场点。
  const readable = timeline.totalFrames - timeline.finaleAt;
  assert.ok(
    readable >= finaleHoldSeconds(5) * FPS - 1,
    `完整榜单可见 ${readable} 帧，应仍有 4.5 秒读数时间`,
  );
  // 最后一个读数在此之前已经淡完，画面确实空着，不是文字还在闪。
  const lastEnd = Math.max(...timeline.segments.map((segment) => segment.end));
  assert.ok(
    timeline.finaleAt >= lastEnd,
    '终场入场不能早于最后一段解说结束',
  );
});

/* -------------------------------------------------------------------------- *
 * 结束语：排在「全部府一起展示」之后，念完再收尾；留空则整段消失
 * -------------------------------------------------------------------------- */

const HOLD_SECONDS = 4.5;

/** 最后一句排名之后接「空一拍 + 片尾停留」的静音，再跟结束语。 */
const withClosing = () =>
  buildTimeline(
    project({
      finalHoldDuration: HOLD_SECONDS,
      audioSegments: [
        { type: 'opening', duration: 1, gapAfter: 1 },
        { type: 'ranking', rank: 3, part: 'rank', duration: 0.5, gapAfter: 0 },
        { type: 'ranking', rank: 3, part: 'name', duration: 1.5, gapAfter: 1 },
        { type: 'ranking', rank: 2, part: 'rank', duration: 1, gapAfter: 0 },
        { type: 'ranking', rank: 2, part: 'name', duration: 2, gapAfter: 1 },
        { type: 'ranking', rank: 1, part: 'rank', duration: 0.5, gapAfter: 0 },
        // 名次 1 念完 → 空一拍 + 片尾全部展示（这段静音由服务端写进 gapAfter）
        { type: 'ranking', rank: 1, part: 'name', duration: 1.5, gapAfter: FINALE_PAUSE_SECONDS + HOLD_SECONDS },
        { type: 'closing', duration: 2, gapAfter: 0 },
      ],
    }),
  );

test('结束语是最后一段，且不点亮任何府', () => {
  const timeline = withClosing();
  const last = timeline.segments[timeline.segments.length - 1];

  assert.equal(last.part, 'closing');
  assert.equal(last.datum, undefined);
  assert.equal(
    timeline.segments.filter((segment) => segment.part === 'closing').length,
    1,
  );
  // 读数集合不受影响：结束语不参与府的点亮/读数。
  assert.equal(
    timeline.segments.filter((segment) => segment.part === 'name').length,
    3,
  );
});

test('结束语在完整榜单展示完之后才开口，念完再留收尾', () => {
  const timeline = withClosing();
  const closing = timeline.segments[timeline.segments.length - 1];
  const pauseFrames = Math.round(FINALE_PAUSE_SECONDS * FPS);
  const holdFrames = Math.round(HOLD_SECONDS * FPS);

  // 最后一句排名的结束点没有因为结束语而移动：读数仍在这里淡出。
  assert.equal(timeline.finalStart, 330);
  // 完整榜单还是「空一拍」之后回来，早于结束语。
  assert.equal(timeline.finaleAt, timeline.finalStart + pauseFrames);
  assert.ok(
    closing.start >= timeline.finaleAt + holdFrames,
    `结束语应等榜单展示满 ${HOLD_SECONDS}s 再开口（实际 ${(closing.start - timeline.finaleAt) / FPS}s）`,
  );

  // 视频 = 结束语结束 + 收尾停留，避免最后一句被切掉。
  const closingEnd = closing.start + closing.duration;
  assert.equal(
    timeline.totalFrames,
    closingEnd + Math.round(CLOSING_HOLD_SECONDS * FPS),
  );
});

test('结束语留空：时间轴、时长、读数与旧版完全一致', () => {
  const withoutClosing = buildTimeline(
    project({
      finalHoldDuration: HOLD_SECONDS,
      audioSegments: [
        { type: 'opening', duration: 1, gapAfter: 1 },
        { type: 'ranking', rank: 3, part: 'rank', duration: 0.5, gapAfter: 0 },
        { type: 'ranking', rank: 3, part: 'name', duration: 1.5, gapAfter: 1 },
        { type: 'ranking', rank: 2, part: 'rank', duration: 1, gapAfter: 0 },
        { type: 'ranking', rank: 2, part: 'name', duration: 2, gapAfter: 1 },
        { type: 'ranking', rank: 1, part: 'rank', duration: 0.5, gapAfter: 0 },
        { type: 'ranking', rank: 1, part: 'name', duration: 1.5, gapAfter: 0 },
      ],
    }),
  );

  assert.ok(
    withoutClosing.segments.every((segment) => segment.part !== 'closing'),
  );
  // 末段仍是最后一句排名：finalStart 就是音频结束点。
  assert.equal(withoutClosing.finalStart, 330);
  // 时长公式没变：音频 + 空一拍 + 片尾停留（边界从秒数取整，允许 1 帧误差）。
  const expectedFrames =
    330 + Math.round((FINALE_PAUSE_SECONDS + HOLD_SECONDS) * FPS);
  assert.ok(
    Math.abs(withoutClosing.totalFrames - expectedFrames) <= 1,
    `总帧数 ${withoutClosing.totalFrames} 应约为 ${expectedFrames}`,
  );
});

/* -------------------------------------------------------------------------- *
 * 逐行合成（per-line）：每行真实时长直接驱动时间轴，跨行不累积偏差。
 * 用一组长短差异极大的真实时长模拟服务端写进 audioSegments 的结果 ——
 * 开场白 16.6s、三行分别约 7 / 7.7 / 5.7s，正是旧「字符数比例」最容易
 * 把句子拦腰截断、让语音与亮起错位的输入。
 * -------------------------------------------------------------------------- */
test('逐行真实时长：各行语音窗口不重叠，府名开口即点亮本行对应的府', () => {
  const timeline = buildTimeline(
    project({
      audioSegments: [
        {type: 'opening', duration: 16.6, gapAfter: 2},
        {type: 'ranking', rank: 3, part: 'rank', duration: 1.2, gapAfter: 0},
        {type: 'ranking', rank: 3, part: 'name', duration: 5.8, gapAfter: 2},
        {type: 'ranking', rank: 2, part: 'rank', duration: 1.0, gapAfter: 0},
        {type: 'ranking', rank: 2, part: 'name', duration: 6.7, gapAfter: 2},
        {type: 'ranking', rank: 1, part: 'rank', duration: 1.1, gapAfter: 0},
        {type: 'ranking', rank: 1, part: 'name', duration: 4.6, gapAfter: 0},
      ],
    }),
  );

  // 时间轴就是音频：每行 name 段的起点 = 该府点亮时刻。
  const names = timeline.segments.filter((segment) => segment.part === 'name');
  assert.equal(names.length, 3);
  names.forEach((segment) => assert.equal(segment.revealAt, segment.start));

  // 相邻段不重叠（边界按绝对秒取整，允许 1 帧误差），句子不会被拦腰截断。
  timeline.segments.forEach((segment, index) => {
    if (index === 0) return;
    assert.ok(
      segment.start >= timeline.segments[index - 1].end - 1,
      `第 ${index} 段与上一段时间窗口重叠`,
    );
  });

  // 每一行府名开口的那一帧，亮的正是这一行的府（倒数揭晓顺序）。
  const expectedRanks = [3, 2, 1];
  names.forEach((segment, index) => {
    const revealed = findRevealedSegmentIndex(
      timeline.segments,
      segment.revealAt,
    );
    assert.equal(
      timeline.segments[revealed]?.datum?.rank,
      expectedRanks[index],
    );
  });
});
