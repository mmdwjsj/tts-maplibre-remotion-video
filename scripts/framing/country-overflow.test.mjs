/**
 * 全图溢出值（countryOverflow）单测。
 *
 * Run with: npm run test:country-overflow
 *
 * 约束：这个参数只在「开场 / 片尾显示整张泰国全图」时，于 fitExtent 算好的
 * 全图视口基础上继续放大 / 缩小；自动取景结果、4 分运镜的 4 个分区镜头、
 * 预览里的 4 个虚线框坐标都不能跟着漂移。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {
  MAP_STAGE,
  COUNTRY_OVERFLOW_MIN,
  COUNTRY_OVERFLOW_MAX,
  COUNTRY_OVERFLOW_DEFAULT,
  applyCountryOverflow,
  countryOverflowFactor,
  normalizeCountryOverflow,
  projectBounds,
  resolveViewport,
  scaleToZoom,
} from '../../src/framing/resolveViewport.ts';
import {
  DEFAULT_ZONE_RECTS,
  zoneViewport,
} from '../../src/framing/quadCamera.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
const geojson = JSON.parse(
  fs.readFileSync(path.join(root, 'src', 'data', 'thailand-provinces.geo.json'), 'utf8'),
);
const ids = ['TH-10', 'TH-11', 'TH-12', 'TH-13', 'TH-14'];
const intro = () =>
  resolveViewport(geojson, ids, {fitMode: 'full-country'}, MAP_STAGE);
const rectCenter = (r) => [(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2];
const bboxOf = (vp) => projectBounds(vp, geojson);

test('规整：缺省 / 非法回落 0，超界夹到 [-90, 400]', () => {
  assert.equal(COUNTRY_OVERFLOW_DEFAULT, 0);
  assert.equal(COUNTRY_OVERFLOW_MIN, -90);
  assert.equal(COUNTRY_OVERFLOW_MAX, 400);
  for (const raw of [undefined, null, '', 'abc', NaN, Infinity]) {
    assert.equal(normalizeCountryOverflow(raw), 0);
  }
  assert.equal(normalizeCountryOverflow(20), 20);
  assert.equal(normalizeCountryOverflow(-35.5), -35.5);
  assert.equal(normalizeCountryOverflow(-500), -90);
  assert.equal(normalizeCountryOverflow(9999), 400);
  assert.equal(normalizeCountryOverflow('30'), 30);
});

test('换算：0 → ×1，正数放大，负数缩小', () => {
  const near = (raw, expected) =>
    assert.ok(
      Math.abs(countryOverflowFactor(raw) - expected) < 1e-9,
      `${raw} → ${countryOverflowFactor(raw)}，期望 ${expected}`,
    );
  near(0, 1);
  near(20, 1.2);
  near(100, 2);
  near(-50, 0.5);
  near(-90, 0.1);
  near(400, 5);
});

test('缺省 / 0 原样返回同一个对象（成片逐帧不变）', () => {
  const vp = intro();
  assert.equal(applyCountryOverflow(vp, undefined), vp);
  assert.equal(applyCountryOverflow(vp, 0), vp);
  assert.equal(applyCountryOverflow(vp, 'abc'), vp);
});

test('正数放大：scale × 倍率，translate 以 rect 中心为轴，其余字段不动', () => {
  const vp = intro();
  const out = applyCountryOverflow(vp, 50);
  const pivot = rectCenter(vp.rect);
  assert.ok(out !== vp);
  assert.ok(Math.abs(out.scale - vp.scale * 1.5) < 1e-6);
  assert.ok(Math.abs(out.zoom - scaleToZoom(vp.scale * 1.5)) < 1e-9);
  assert.ok(Math.abs(out.translate[0] - (pivot[0] + (vp.translate[0] - pivot[0]) * 1.5)) < 1e-6);
  assert.ok(Math.abs(out.translate[1] - (pivot[1] + (vp.translate[1] - pivot[1]) * 1.5)) < 1e-6);
  assert.ok(Math.abs(out.visibleLonSpan - vp.visibleLonSpan / 1.5) < 1e-9);
  // 只改这四个字段；取景模式、矩形、压扁、覆盖等一律沿用基准视口。
  for (const key of ['mode', 'requestedMode', 'rect', 'squash', 'coverage', 'center', 'stage', 'referenceZoom']) {
    assert.deepEqual(out[key], vp[key], `${key} 不应被溢出调整改动`);
  }
});

test('负数缩小：倍率 < 1，视野跨度反向变大', () => {
  const vp = intro();
  const out = applyCountryOverflow(vp, -50);
  assert.ok(Math.abs(out.scale - vp.scale * 0.5) < 1e-6);
  assert.ok(Math.abs(out.visibleLonSpan - vp.visibleLonSpan / 0.5) < 1e-9);
  assert.ok(out.zoom < vp.zoom);
});

test('几何：缩放后全图外接框按倍率放大 / 缩小，中心不动', () => {
  const vp = intro();
  const base = bboxOf(vp);
  const baseCenter = [(base[0][0] + base[1][0]) / 2, (base[0][1] + base[1][1]) / 2];
  for (const pct of [50, -30]) {
    const k = countryOverflowFactor(pct);
    const box = bboxOf(applyCountryOverflow(vp, pct));
    const center = [(box[0][0] + box[1][0]) / 2, (box[0][1] + box[1][1]) / 2];
    const expectedW = (base[1][0] - base[0][0]) * k;
    const expectedH = (base[1][1] - base[0][1]) * k;
    assert.ok(Math.abs((box[1][0] - box[0][0]) - expectedW) < 1, `宽 ${pct}%`);
    assert.ok(Math.abs((box[1][1] - box[0][1]) - expectedH) < 1, `高 ${pct}%`);
    assert.ok(Math.abs(center[0] - baseCenter[0]) < 1, `中心 x ${pct}%`);
    assert.ok(Math.abs(center[1] - baseCenter[1]) < 1, `中心 y ${pct}%`);
  }
});

test('分区镜头不受影响：基准视口必须保持未缩放', () => {
  const vp = intro();
  const core = {x0: 0, y0: 10, x1: 1080, y1: 1900};
  const rect = DEFAULT_ZONE_RECTS[0];
  const base = zoneViewport(vp, rect, core);
  const adjusted = applyCountryOverflow(vp, 50);
  const drifted = zoneViewport(adjusted, rect, core);
  // 若误把缩放后的全图当基准，分区 scale 会被带偏 —— 证明必须分开。
  assert.ok(Math.abs(drifted.scale - base.scale * 1.5) < 1e-6);
  assert.notEqual(drifted.scale, base.scale);
  // 正确做法：分区始终用未缩放的 vp。
  assert.equal(zoneViewport(vp, rect, core).scale, base.scale);
});

test('静态同源断言：共享模块 / 成片 / 服务端 / 页面四处接线一致', () => {
  const shared = read('src/framing/resolveViewport.ts');
  assert.ok(shared.includes('countryOverflow?: number'));
  assert.ok(shared.includes('export const applyCountryOverflow'));
  assert.ok(shared.includes('export const projectBounds'));

  const render = read('src/video/ThailandRankingVideo.tsx');
  assert.ok(render.includes('applyCountryOverflow(framingIntro'));
  assert.ok(render.includes('country: framingCountry'));
  assert.ok(render.includes('viewports[zone] = zoneViewport(framingIntro'));
  assert.ok(render.includes('blendViewport(framingCountry, framingTarget'));

  const server = read('scripts/web-server.mjs');
  assert.ok(server.includes('applyCountryOverflow('));
  assert.ok(server.includes('countryViewport: framingSummary(countryViewport)'));
  assert.ok(server.includes('countryOverflowBox'));
  assert.ok(server.includes('framing: body.framing ?? {}'));

  const page = read('public/index.html');
  assert.ok(page.includes('id="countryOverflow"'));
  assert.ok(page.includes('framing.countryOverflow ='));
  assert.ok(page.includes('"#countryOverflow"'));
  assert.ok(page.includes('payload.countryOverflowBox'));
  assert.ok(page.includes('payload.countryViewport'));
  assert.ok(page.includes('片头/片尾全图'));

  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.scripts['test:country-overflow']);
});
