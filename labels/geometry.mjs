/**
 * 府级标签几何内核（零业务逻辑，Node 与浏览器都能跑）。
 *
 * 四件事：
 *  1. 把 GeoJSON MultiPolygon 投影成屏幕多边形（所有部件 / 所有洞都保留）
 *  2. Polylabel：府内距所有边界最远的点（最大内切圆中心），含洞边界
 *  3. 矩形 ⊂ Polygon 的**真正覆盖关系**：用 polygon-clipping 做布尔差，
 *     而不是只测四个角 —— 凹边界、岛中洞都会让「四角在内」误判
 *  4. 候选点、最大可容纳矩形快速过滤、矩形碰撞、安全距离
 */
import polygonClipping from 'polygon-clipping';

export const pointInRing = (x, y, ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) &&
        x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
};

/** polygon = [outerRing, hole1, ...]；洞内不算在多边形内部。 */
export const pointInPolygon = (x, y, polygon) => {
  if (!polygon.length || !pointInRing(x, y, polygon[0])) return false;
  for (let i = 1; i < polygon.length; i += 1) {
    if (pointInRing(x, y, polygon[i])) return false;
  }
  return true;
};

export const pointInProvince = (x, y, polygons) =>
  polygons.some((polygon) => pointInPolygon(x, y, polygon));

const distToSegment = (x, y, a, b) => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return Math.hypot(x - a[0], y - a[1]);
  let t = ((x - a[0]) * dx + (y - a[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(x - (a[0] + t * dx), y - (a[1] + t * dy));
};

/** 到所有部件、所有环（含洞）边界的最小距离。 */
export const distanceToBoundary = (x, y, polygons) => {
  let best = Infinity;
  for (const polygon of polygons) {
    for (const ring of polygon) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
        const d = distToSegment(x, y, ring[j], ring[i]);
        if (d < best) best = d;
      }
    }
  }
  return best;
};

/** 内部为正、外部为负：Polylabel 的目标函数。 */
export const signedDistance = (x, y, polygons, polygonsForInside = polygons) => {
  const d = distanceToBoundary(x, y, polygons);
  return pointInProvince(x, y, polygonsForInside) ? d : -d;
};

/** Ramer-Douglas-Peucker，阈值是屏幕像素；必须在投影之后调用。 */
export const simplifyRing = (points, tolerance) => {
  if (points.length <= 3) return points;
  const sqTol = tolerance * tolerance;
  const sqSegDist = (p, a, b) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    let t = len2 < 1e-12 ? 0 : ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy)) ** 2;
  };
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop();
    let maxDist = 0;
    let index = -1;
    for (let i = first + 1; i < last; i += 1) {
      const d = sqSegDist(points[i], points[first], points[last]);
      if (d > maxDist) {
        maxDist = d;
        index = i;
      }
    }
    if (index > 0 && maxDist > sqTol) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }
  return points.filter((_, i) => keep[i] === 1);
};

const ringArea = (ring) => {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    sum += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return sum / 2;
};

export const bboxOfPolygons = (polygons) => {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const polygon of polygons) {
    for (const ring of polygon) {
      for (const [x, y] of ring) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
    }
  }
  return {x0, y0, x1, y1};
};

/**
 * Polylabel：最大内切圆中心。
 * 先在整个 bbox 上打一层均匀网格取种子，再以固定 16 方向做变步长爬山。
 * 确定性（无随机）、带洞（signedDistance 计入洞边界）、可被缓存。
 */
export const polylabel = (polygons, precision = 0.35) => {
  const bbox = bboxOfPolygons(polygons);
  const w = bbox.x1 - bbox.x0;
  const h = bbox.y1 - bbox.y0;
  if (w <= 0 || h <= 0) return {x: bbox.x0, y: bbox.y0, distance: 0};
  const cells = 12;
  const stepX = w / cells;
  const stepY = h / cells;
  let best = {x: bbox.x0 + w / 2, y: bbox.y0 + h / 2, distance: -Infinity};
  // 网格种子：中心优先，再按行列展开，保证同输入同结果。
  for (let iy = 0; iy < cells; iy += 1) {
    for (let ix = 0; ix < cells; ix += 1) {
      const x = bbox.x0 + (ix + 0.5) * stepX;
      const y = bbox.y0 + (iy + 0.5) * stepY;
      const d = signedDistance(x, y, polygons);
      if (d > best.distance) best = {x, y, distance: d};
    }
  }
  let radius = Math.max(stepX, stepY);
  const directions = 16;
  while (radius > precision) {
    let improved = false;
    for (let i = 0; i < directions; i += 1) {
      const angle = (i * 2 * Math.PI) / directions;
      const x = best.x + Math.cos(angle) * radius;
      const y = best.y + Math.sin(angle) * radius;
      const d = signedDistance(x, y, polygons);
      if (d > best.distance + 1e-9) {
        best = {x, y, distance: d};
        improved = true;
      }
    }
    if (!improved) radius /= 2;
  }
  return best;
};

/**
 * 投影 GeoJSON → 屏幕多边形。
 * 返回 polygons: [[outerRing, hole...], ...]，环为闭合的屏幕点数组。
 * 简化阈值 0.6px：泰国 77 府最密的环 1658 点，简化后通常几十~两百点。
 */
export const projectProvinces = (geo, projection, tolerance = 0.6) =>
  geo.features.map((feature) => {
    const coordinates = feature.geometry.coordinates;
    const polygons = coordinates.map((polygon) =>
      polygon.map((rawRing) => {
        const pts = rawRing.map(([lon, lat]) => projection([lon, lat]) ?? [0, 0]);
        const simplified = simplifyRing(pts, tolerance);
        if (simplified.length < 3) return simplified;
        const first = simplified[0];
        const last = simplified.at(-1);
        if (Math.hypot(first[0] - last[0], first[1] - last[1]) > 0.01) {
          simplified.push([first[0], first[1]]);
        }
        return simplified;
      }).filter((ring) => ring.length >= 3),
    ).filter((polygon) => polygon.length > 0 && Math.abs(ringArea(polygon[0])) > 0.5);
    const bbox = bboxOfPolygons(polygons);
    const pole = polylabel(polygons);
    return {
      id: String(feature.properties.provinceId).toUpperCase(),
      provinceEn: feature.properties.provinceEn,
      provinceTh: feature.properties.provinceTh,
      polygons,
      bbox,
      pole,
    };
  });

/** 矩形（可旋转）→ polygon-clipping 的 MultiPolygon 格式。 */
export const rectRing = (cx, cy, width, height, angle = 0) => {
  const hw = width / 2;
  const hh = height / 2;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const corners = [
    [-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh],
  ].map(([x, y]) => [cx + x * cos - y * sin, cy + x * sin + y * cos]);
  // polygon-clipping 接受未闭合环；这里显式闭合，避免不同版本的容差差异。
  return [...corners, corners[0]];
};

export const rectCorners = (cx, cy, width, height, angle = 0) =>
  rectRing(cx, cy, width, height, angle).slice(0, 4);

const multiPolygon = (ring) => [[ring]];

const areaOfMultiPolygon = (result) => {
  let sum = 0;
  for (const polygon of result ?? []) {
    sum += Math.abs(ringArea(polygon[0]));
    for (let i = 1; i < polygon.length; i += 1) {
      sum -= Math.abs(ringArea(polygon[i]));
    }
  }
  return sum;
};

/**
 * 矩形与府的真实覆盖关系。
 * 四角在内只是必要不充分条件，这里用经过验证的 polygon-clipping 做
 * 「矩形 − 府」布尔差：差集面积 <= eps 才说明整个矩形都在府内。
 * clearance > 0 时先把矩形外扩，等于要求矩形到边界留出安全距离。
 */
export const rectangleCoverage = (cx, cy, width, height, angle, province, clearance = 0) => {
  const ring = rectRing(cx, cy, width + clearance * 2, height + clearance * 2, angle);
  let outside = [];
  try {
    outside = polygonClipping.difference(
      multiPolygon(ring),
      province.polygons,
    );
  } catch {
    // 极少数自交 / 退化环会让布尔运算抛错：这一律判为「未覆盖」，
    // 由上层换候选，绝不静默当成通过。
    return {inside: false, outsideArea: Infinity, cornersInside: false};
  }
  const outsideArea = areaOfMultiPolygon(outside);
  const cornersInside = rectCorners(cx, cy, width, height, angle).every(([x, y]) =>
    pointInProvince(x, y, province.polygons),
  );
  return {
    inside: outsideArea <= 0.02,
    outsideArea,
    cornersInside,
  };
};

/** 射线与所有边求交，返回从点出发沿单位方向到最近边界的距离。 */
const rayToBoundary = (x, y, dx, dy, polygons) => {
  let best = Infinity;
  for (const polygon of polygons) {
    for (const ring of polygon) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
        const ax = ring[j][0];
        const ay = ring[j][1];
        const ex = ring[i][0] - ax;
        const ey = ring[i][1] - ay;
        const den = dx * ey - dy * ex;
        if (Math.abs(den) < 1e-12) continue;
        const qx = ax - x;
        const qy = ay - y;
        const t = (qx * ey - qy * ex) / den;
        const u = (qx * dy - qy * dx) / den;
        if (t > 0 && u >= 0 && u <= 1 && t < best) best = t;
      }
    }
  }
  return best;
};

/**
 * 候选点的「最大可容纳矩形」快速过滤：沿矩形四个半轴射线到边界的距离，
 * 得到该点能容纳的最大 W/H。小于标签需求就跳过昂贵的布尔运算。
 * 注意这是必要条件（凹形府仍可能不合格），只用于剪枝，最终以
 * rectangleCoverage 为准。
 */
export const maxFitSize = (x, y, angle, province) => {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const ux = [cos, sin];
  const uy = [-sin, cos];
  const dirs = [
    [-ux[0], -ux[1]], [ux[0], ux[1]], [-uy[0], -uy[1]], [uy[0], uy[1]],
  ];
  const [left, right, up, down] = dirs.map(([dx, dy]) =>
    rayToBoundary(x, y, dx, dy, province.polygons),
  );
  const cap = (v) => (Number.isFinite(v) ? Math.min(v, 1e5) : 0);
  return {
    width: cap(left) + cap(right),
    height: cap(up) + cap(down),
    left: cap(left),
    right: cap(right),
    up: cap(up),
    down: cap(down),
  };
};

/** 两个（可旋转）矩形是否相交：用 polygon-clipping 的交集面积判定。 */
export const rectsOverlap = (a, b, gap = 0) => {
  // 水平矩形（本轮默认角度）走 AABB 快速路径：联合避让会做上万次判定，
  // 每次都调多边形布尔交会白白慢一个数量级。倾斜角启用时才走布尔交。
  if ((a.angle ?? 0) === 0 && (b.angle ?? 0) === 0) {
    return !(
      a.x + a.width / 2 + gap <= b.x - b.width / 2 ||
      b.x + b.width / 2 + gap <= a.x - a.width / 2 ||
      a.y + a.height / 2 + gap <= b.y - b.height / 2 ||
      b.y + b.height / 2 + gap <= a.y - a.height / 2
    );
  }
  const ra = rectRing(a.x, a.y, a.width + gap * 2, a.height + gap * 2, a.angle ?? 0);
  const rb = rectRing(b.x, b.y, b.width, b.height, b.angle ?? 0);
  try {
    return areaOfMultiPolygon(polygonClipping.intersection(
      multiPolygon(ra), multiPolygon(rb),
    )) > 0.02;
  } catch {
    // 保守起见：算不出来就当作重叠，交给避让换位置。
    return true;
  }
};

export const rectInsideBounds = (rect, bounds, margin = 0) => {
  const corners = rectCorners(rect.x, rect.y, rect.width, rect.height, rect.angle ?? 0);
  return corners.every(([x, y]) =>
    x >= bounds.x0 + margin && x <= bounds.x1 - margin &&
    y >= bounds.y0 + margin && y <= bounds.y1 - margin);
};
