/**
 * 4 分运镜的几何与规则测试。
 *
 * 用真实 77 府 GeoJSON + 真实 full-country 视口，验证：分区映射、比例解析、
 * 8 个操作点缩放、默认框、分区视口的像素等价性、以及解说时间线 → 镜头序列。
 * 页面 index.html 里有一份等价的 JS 缩放逻辑，这里同时守住它的规则。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const load = (relative) => import(pathToFileURL(path.join(root, relative)).href);
const quad = await load('src/framing/quadCamera.ts');
const framing = await load('src/framing/resolveViewport.ts');
const geo = JSON.parse(
  fs.readFileSync(path.join(root, 'src/data/thailand-provinces.geo.json'), 'utf8'),
);

const STAGE = framing.MAP_STAGE;
const RATIO = quad.parseZoneRatio('9:15');
const rect = (x0, y0, x1, y1) => ({x0, y0, x1, y1});
const wh = (r) => (r.x1 - r.x0) / (r.y1 - r.y0);
const close = (a, b, message, tolerance = 1e-6) =>
  assert.ok(Math.abs(a - b) < tolerance, `${message}: ${a} vs ${b}`);

const introViewport = () =>
  framing.resolveViewport(geo, [], {fitMode: 'full-country'}, STAGE);

test('分区映射覆盖 77 府，颜色区数量与确认后的归属一致', () => {
  assert.equal(Object.keys(quad.PROVINCE_ZONES).length, 77);
  const counts = {};
  for (const zone of Object.values(quad.PROVINCE_ZONES)) {
    counts[zone] = (counts[zone] ?? 0) + 1;
  }
  // 春武里 TH-20、罗勇 TH-21 在东北/中部框交叉带，那空那育 TH-26 在中部
  // 北缘；三府均由用户确认固定归中部。
  assert.deepEqual(counts, {north: 20, northeast: 25, central: 18, south: 14});
  assert.equal(quad.zoneOfProvince('th-50'), 'north');
  assert.equal(quad.zoneOfProvince('TH-34'), 'northeast');
  assert.equal(quad.zoneOfProvince('TH-10'), 'central');
  assert.equal(quad.zoneOfProvince('TH-96'), 'south');
  assert.equal(quad.zoneOfProvince('TH-20'), 'central', '春武里归中部');
  assert.equal(quad.zoneOfProvince('TH-21'), 'central', '罗勇归中部');
  assert.equal(quad.zoneOfProvince('TH-26'), 'central', '那空那育归中部');
  assert.equal(quad.zoneOfProvince('th-26'), 'central', '大小写不敏感');
  assert.equal(quad.zoneOfProvince('TH-99'), null);
});

test('分区比例：9:15 合法，0:0 / 负数 / 非数字 / 分母 0 都解除锁定', () => {
  close(quad.parseZoneRatio('9:15').ratio, 0.6, '9:15');
  close(quad.parseZoneRatio('3:5').ratio, 0.6, '3:5');
  close(quad.parseZoneRatio(' 0.6 : 1 ').ratio, 0.6, '带空格');
  close(quad.parseZoneRatio('9：15').ratio, 0.6, '全角冒号');
  for (const bad of ['0:0', '0:15', '-1:15', '9:-15', 'abc', '', '9', null, undefined]) {
    assert.equal(quad.parseZoneRatio(bad), null, `非法比例 ${String(bad)}`);
  }
});

test('8 个操作点：比例锁定时宽长比恒定，非法比例时边中点只改一维', () => {
  const start = rect(100, 100, 400, 600); // 300 x 500 = 0.6
  for (const handle of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
    for (const [dx, dy] of [[60, 0], [0, 90], [50, 50], [-30, -30]]) {
      const next = quad.resizeZoneRect(start, handle, dx, dy, RATIO, STAGE);
      close(wh(next), 0.6, `${handle} 等比 ${dx},${dy}`, 1e-9);
      assert.ok(next.x1 - next.x0 >= quad.MIN_ZONE_SIZE);
      assert.ok(next.y1 - next.y0 >= quad.MIN_ZONE_SIZE);
    }
  }
  const free = quad.resizeZoneRect(start, 'e', 100, 0, null, STAGE);
  close(free.x1 - free.x0, 400, '自由模式宽度');
  close(free.y1 - free.y0, 500, '自由模式高度不变');
  const moved = quad.resizeZoneRect(start, 'move', 30, -20, RATIO, STAGE);
  close(moved.x0, 130, '整体移动 x0');
  close(moved.y1, 580, '整体移动 y1');
  close(wh(moved), 0.6, '整体移动保持比例');
});

test('请求里的 4 个框：补齐数量、丢弃非法值、收敛到比例、夹在画布内', () => {
  const defaults = quad.defaultZoneRects(introViewport(), geo, RATIO);
  assert.equal(defaults.length, 4);
  const sanitized = quad.sanitizeZoneRects(
    [rect(10, 10, 300, 200), {x0: 'x', y0: 1, x1: 2, y1: 3}, rect(0, 0, 0, 0)],
    RATIO,
    defaults,
    STAGE,
  );
  assert.equal(sanitized.length, 4);
  sanitized.forEach((r) => {
    close(wh(r), 0.6, '规整后比例', 1e-9);
    assert.ok(r.x0 >= 0 && r.y0 >= 0 && r.x1 <= STAGE.width && r.y1 <= STAGE.height);
  });
  close(wh(sanitized[0]), 0.6, '第一个框被收敛');
  ['x0', 'y0', 'x1', 'y1'].forEach((key) =>
    close(sanitized[3][key], defaults[3][key], `缺失的第 4 个框用默认值 ${key}`, 1e-6),
  );
});

test('默认框 = 用户实调并生成视频的那 4 个框（固化 stage 坐标）', () => {
  // 来自 out/generated/thai-rank.props.json 的 project.zoneRects，4 个框都是
  // 9:15，是用户 2026-11-30 手动调整后确认要固化的默认取景。
  quad.DEFAULT_ZONE_RECTS.forEach((r) =>
    close(wh(r), 0.6, '固化默认框 9:15', 1e-6),
  );
  const intro = introViewport();
  const rects = quad.defaultZoneRects(intro, geo, RATIO);
  assert.equal(rects.length, 4);
  rects.forEach((r) => close(wh(r), 0.6, '默认 9:15', 1e-6));
  // 9:15 时 defaultZoneRects 精确等于固化坐标（equalAreaRatioRect 对已是
  // 9:15 的框不改变面积/中心，clamp 也不裁它们）。
  rects.forEach((r, index) => {
    const ref = quad.DEFAULT_ZONE_RECTS[index];
    ['x0', 'y0', 'x1', 'y1'].forEach((key) =>
      close(r[key], ref[key], `默认框 ${index} ${key} 与固化值一致`, 1e-4),
    );
  });
  const [north, northeast, central, south] = rects;
  assert.ok(north.y0 < south.y0, '北部框在南部框上方');
  assert.ok(northeast.x1 > north.x1, '东北部框在北部框右侧');
  assert.ok(south.y1 > central.y1, '南部框延伸得比中部更靠下');

  // 用户改分区比例时，仍按「面积相等」等比规整到新比例；非法比例则原样
  // 返回、解除锁定（这两条由 equalAreaRatioRect / sanitizeZoneRects 保证）。
  const square = quad.defaultZoneRects(intro, geo, quad.parseZoneRatio('1:1'));
  square.forEach((r) => close(wh(r), 1, '改成 1:1 后等比规整', 1e-6));
  const free = quad.defaultZoneRects(intro, geo, quad.parseZoneRatio('0:0'));
  free.forEach((r, index) =>
    close(wh(r), wh(quad.DEFAULT_ZONE_RECTS[index]), '非法比例解除锁定', 1e-6),
  );
});

test('分区视口 = 把虚线框放大到核心框并中心对齐（逐点像素等价）', () => {
  const intro = introViewport();
  const core = intro.rect;
  const rects = quad.defaultZoneRects(intro, geo, RATIO);
  for (const box of rects) {
    const zp = quad.zoneViewport(intro, box, core);
    const bc = [(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2];
    const cc = [(core.x0 + core.x1) / 2, (core.y0 + core.y1) / 2];
    const k = Math.min(
      (core.x1 - core.x0) / (box.x1 - box.x0),
      (core.y1 - core.y0) / (box.y1 - box.y0),
    );
    const p0 = framing.createProjection(intro);
    const p1 = framing.createProjection(zp);
    for (const [x, y] of [
      bc,
      [box.x0, box.y0],
      [box.x1, box.y0],
      [box.x0, box.y1],
      [box.x1, box.y1],
      [(box.x0 + box.x1) / 2, box.y0],
    ]) {
      const lonlat = p0.invert([x, y]);
      assert.ok(lonlat, '全图投影可 invert');
      const got = p1(lonlat);
      close(got[0], cc[0] + k * (x - bc[0]), 'zone 投影 x');
      close(got[1], cc[1] + k * (y - bc[1]), 'zone 投影 y');
    }
  }
});

test('镜头序列：开场到首个分区、同区不运镜、跨区才运镜、片尾回全图', () => {
  const provinces = [
    {provinceId: 'TH-50', windowStart: 30, revealAt: 60}, // 北
    {provinceId: 'TH-57', windowStart: 90, revealAt: 120}, // 北（同区，不动）
    {provinceId: 'TH-34', windowStart: 150, revealAt: 180}, // 东北（跨区）
    {provinceId: 'TH-10', windowStart: 210, revealAt: 240}, // 中（跨区）
  ];
  const shots = quad.buildCameraShots(
    provinces,
    {start: 5, end: 60},
    260,
    280,
  );
  assert.deepEqual(
    shots.map((s) => [s.from, s.to]),
    [
      ['country', 'north'],
      ['north', 'northeast'],
      ['northeast', 'central'],
      ['central', 'country'],
    ],
  );
  assert.equal(shots[1].start, 150, '跨区运镜在该府名次播报段开始');
  assert.equal(shots[1].end, 180, '跨区运镜在府名开口落位');
  assert.equal(shots[3].start, 260, '片尾从最后一名念完开始');
  assert.equal(shots[3].end, 280, '完整榜单亮起时已回到全图');

  const at = (frame) => quad.cameraStateAtFrame(shots, frame);
  assert.deepEqual(at(0), {from: 'country', to: 'country', progress: 1});
  assert.equal(at(30).to, 'north');
  assert.ok(at(30).progress > 0 && at(30).progress < 1, '开场运镜进行中');
  assert.equal(at(100).to, 'north');
  assert.equal(at(100).progress, 1, '同区解说镜头静止');
  assert.equal(at(160).from, 'north');
  assert.equal(at(160).to, 'northeast');
  assert.equal(at(200).to, 'northeast');
  assert.equal(at(290).to, 'country');
  assert.equal(at(290).progress, 1, '片尾固定在全图');
});

test('那空那育 TH-26 归中部：解说它时镜头落到中部框', () => {
  // 若误归东北部，TH-26 与前面的 TH-34 同区，运镜会被推迟到 TH-10 才发生。
  const shots = quad.buildCameraShots(
    [
      {provinceId: 'TH-34', windowStart: 20, revealAt: 50}, // 东北
      {provinceId: 'TH-26', windowStart: 90, revealAt: 120}, // 中部（本次改归）
      {provinceId: 'TH-10', windowStart: 210, revealAt: 240}, // 中部（同区不再运镜）
    ],
    {start: 0, end: 50},
    150,
    170,
  );
  assert.deepEqual(
    shots.map((s) => [s.from, s.to]),
    [
      ['country', 'northeast'],
      ['northeast', 'central'],
      ['central', 'country'],
    ],
  );
  assert.equal(shots[1].start, 90, '跨区运镜由 TH-26 自己触发');
  assert.equal(shots.length, 3, 'TH-26 与 TH-10 同属中部，不额外产生运镜');
});

test('整体模式（默认）不产生任何镜头切换', () => {
  const config = quad.normalizeQuadCamera(
    {cameraMode: 'whole'},
    quad.defaultZoneRects(introViewport(), geo, RATIO),
    STAGE,
  );
  assert.equal(config.cameraMode, 'whole');
  assert.equal(quad.buildCameraShots([], {start: 0, end: 0}, 100, 118).length, 0);
});
