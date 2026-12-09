/**
 * 两阶段标签布局引擎（固定字号，永不缩小）。
 *
 * 阶段一 · 单府解说：按当前显示列真正可见的行拼成一个矩形，
 *         隐藏的列不占宽也不占高。
 * 阶段二 · 片尾全图：只画两位排名编号，矩形就是编号本身。
 *
 * 两个阶段共用同一套「Polylabel → 两轮候选 → 矩形适配 → 严格覆盖 → 评分」
 * 流程，但各自独立算、独立避让，不复用彼此的落位。
 */
import * as G from './geometry.mjs';

export const DEFAULT_CONFIG = {
  /** 矩形到府边界的最小安全距离（屏幕像素）。 */
  clearance: 4,
  /** 两个标签矩形之间的最小间距。 */
  minGap: 6,
  /** 粗搜索半径系数（× Polylabel 最大内切圆半径）+ 固定像素补齐。 */
  coarseRatios: [0, 0.45, 1.0, 1.8],
  coarseMinStep: 10,
  /**
   * 额外的固定像素半径：Polylabel 内切圆半径在曼谷周边的小府里只有几像素，
   * 只按它取候选会让编号「挪不开」，密集区必然互撞。这几档半径允许编号
   * 受控溢出到府外一点，换来零重叠；代价已记在 outsideArea / shiftPx。
   */
  coarsePixels: [20, 40, 64, 96],
  /** 精细搜索：粗搜得分最高的 topK 个位置，邻域用这几个像素步长。 */
  fineTopK: 3,
  fineSteps: [4, 9],
  /** 矩形倾斜角（弧度）。本轮默认只有 0，接口已预留。 */
  angles: [0],
  /**
   * 受控溢出：不再按溢出比例判「无解」。默认倍率 2 的标签比全图视口下的
   * 小府大一个数量级，物理上放不进府内是常态；引擎改为在候选里挑
   * 「府外面积最小」的那个，并把溢出面积/比例如实写进结果。
   * 只有候选集为空、或矩形越出画面 / 撞进禁入区才标 manual。
   */
  maxOverflowRatio: 1,
  /** 每个标签最终保留的候选数。 */
  topK: 16,
  /**
   * 密集小府的「连续微调环」半径（屏幕像素）。粗网格只有 20/40/64/96
   * 四档固定半径，近处缺 6~30px 的连续采样：曼谷湾一圈编号相挤时，
   * 引擎只能跳到 64px 外找零碰撞点，把编号推离自己的府。
   * 只在片尾联合避让（标签数 > 1）时生成，单府解说不付这份开销。
   */
  fineRingRadii: [6, 10, 14, 18, 22, 26, 30],
  /** 候选分层保留的距离档位上界；前几档保证 0~32px 连续空间有名额。 */
  distanceBands: [8, 16, 24, 32, 48, 64, 96, Infinity],
  /** 联合避让迭代轮数。 */
  maxRounds: 10,
  bounds: null,
  keepOuts: [],
};

const DIRECTIONS = [
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [0.7071, 0.7071], [-0.7071, 0.7071],
  [0.7071, -0.7071], [-0.7071, -0.7071],
];

/** 粗搜索 + 精细搜索：以 Polylabel 为起点，在府内生成一批候选位置。 */
export const buildCandidatePoints = (province, config, fineRing = false) => {
  const {pole} = province;
  const base = Math.max(pole.distance, config.coarseMinStep);
  const seen = new Set();
  const points = [];
  const add = (x, y) => {
    const key = `${Math.round(x * 4)}:${Math.round(y * 4)}`;
    if (seen.has(key)) return;
    seen.add(key);
    points.push({x, y});
  };
  add(pole.x, pole.y);
  // 第一轮：中心 / 上下左右 / 四角 / 更远距离的网格点。
  const radii = config.coarseRatios.map((ratio) => base * ratio);
  radii.push(...(config.coarsePixels ?? []));
  for (const radius of radii) {
    if (radius < 1e-6) continue;
    for (const [dx, dy] of DIRECTIONS) add(pole.x + dx * radius, pole.y + dy * radius);
  }
  // 第二轮：Polylabel 周围 6~30px 的连续微调环。粗网格的固定半径档之间
  // 有大片空白，密集区「往下挪 9px 就避开邻居」这类解根本不会被采样。
  if (fineRing) {
    for (const radius of config.fineRingRadii ?? []) {
      for (const [dx, dy] of DIRECTIONS) {
        add(pole.x + dx * radius, pole.y + dy * radius);
      }
    }
  }
  return points;
};

const rectArea = (r) => r.width * r.height;

/**
 * 给一个候选位置打分。
 * 硬约束优先级：完全在府内 > 满足安全距离 > 溢出受控 > 越界 / 撞禁入区。
 * 溢出不是失败但会被如实记录；字号从头到尾没有缩小路径。
 */
export const evaluateCandidate = (
  point,
  angle,
  rect,
  province,
  config,
  neighbours = [],
) => {
  const fit = G.maxFitSize(point.x, point.y, angle, province);
  const coverage = G.rectangleCoverage(
    point.x, point.y, rect.width, rect.height, angle, province, 0,
  );
  const clearanceOk = coverage.inside
    ? G.rectangleCoverage(
        point.x, point.y, rect.width, rect.height, angle, province, config.clearance,
      ).inside
    : false;
  const outsideArea = Number.isFinite(coverage.outsideArea)
    ? Math.min(coverage.outsideArea, rectArea(rect))
    : rectArea(rect);
  const overflowRatio = outsideArea / Math.max(1, rectArea(rect));
  const distToPole = Math.hypot(point.x - province.pole.x, point.y - province.pole.y);
  /**
   * 锚点归属：矩形装不下府时允许溢出，但**中心不能离开本府**。
   * 07(TH-75 夜功府) 曾被推到 64px 外的海面上，就是因为旧代价只按
   * 溢出面积线性计分，远处零碰撞反而比近处溢出更「便宜」。
   */
  const centerInside = G.pointInProvince(point.x, point.y, province.polygons);
  const candidateRect = {
    x: point.x, y: point.y,
    width: rect.width, height: rect.height, angle,
  };
  let collisions = 0;
  for (const other of neighbours) {
    if (G.rectsOverlap(candidateRect, other, config.minGap / 2)) collisions += 1;
  }
  const outOfBounds = config.bounds && !G.rectInsideBounds(candidateRect, config.bounds)
    ? 1
    : 0;
  const inKeepOut = config.keepOuts.some((keepOut) =>
    G.rectsOverlap(candidateRect, {
      x: (keepOut.x0 + keepOut.x1) / 2,
      y: (keepOut.y0 + keepOut.y1) / 2,
      width: keepOut.x1 - keepOut.x0,
      height: keepOut.y1 - keepOut.y0,
      angle: 0,
    }),
  ) ? 1 : 0;
  const tooMuchOverflow = overflowRatio > config.maxOverflowRatio ? 1 : 0;

  const cost =
    (coverage.inside ? 0 : 240000) +
    (clearanceOk ? 0 : 22000) +
    outsideArea * 14 +
    tooMuchOverflow * 600000 +
    Math.max(0, rect.width - fit.width) * 24 +
    Math.max(0, rect.height - fit.height) * 24 +
    // 中心离府是「位置错」而非「装不下」，量级压过所有几何代价；
    // 但仍低于 collisions，零重叠铁律不会被这条约束撬开。
    (centerInside ? 0 : 2000000) +
    // 位移超线性：近处微调几乎免费，远跳随距离平方迅速变贵。
    distToPole * 2 +
    distToPole * distToPole * 24 +
    collisions * 10000000 +
    outOfBounds * 3000000 +
    inKeepOut * 3000000;

  return {
    ...point,
    angle,
    width: rect.width,
    height: rect.height,
    fit,
    coverage,
    clearanceOk,
    centerInside,
    outsideArea,
    overflowRatio,
    distToPole,
    collisions,
    outOfBounds,
    inKeepOut,
    cost,
    // 越出画面 / 撞禁入区只是在 cost 里扣分并记进 warnings，不判「无解」：
    // 分区镜头里大标签越界是常态，仍要给出府外面积最小的那个位置。
    warnings: [
      outOfBounds ? 'OUT_OF_BOUNDS' : null,
      inKeepOut ? 'KEEP_OUT' : null,
      tooMuchOverflow ? 'OVERFLOW_LIMIT' : null,
      centerInside ? null : 'CENTER_OUTSIDE',
    ].filter(Boolean),
    mode: coverage.inside && clearanceOk ? 'inside' : 'overflow',
  };
};

/**
 * 单个标签的候选集：粗搜 → 取分最高的几个 → 邻域精细搜 → 按距离档保留 topK。
 * options.rankNeighbours 只参与「保留哪些候选」的排序，不写进 candidate.cost
 * （cost 必须保持纯几何，联合避让阶段会另行实时计算碰撞）。
 */
export const buildCandidateSet = (
  province, rect, config, neighbours = [], options = {},
) => {
  const coarse = buildCandidatePoints(province, config, options.fineRing === true);
  const scored = [];
  for (const angle of config.angles) {
    for (const point of coarse) {
      scored.push(evaluateCandidate(point, angle, rect, province, config, neighbours));
    }
  }
  scored.sort((a, b) => a.cost - b.cost || a.x - b.x || a.y - b.y);
  // 快速过滤：最大可容纳矩形明显不够的位置不进精细搜索，但全部保留在
  // 候选集里（受控溢出路径仍可能需要它们），避免小府出现「零候选」。
  const seeds = scored
    .filter((c) => c.fit.width >= rect.width * 0.55 && c.fit.height >= rect.height * 0.55)
    .slice(0, config.fineTopK);
  const fineSeeds = seeds.length ? seeds : scored.slice(0, config.fineTopK);
  for (const seed of fineSeeds) {
    for (const step of config.fineSteps) {
      for (const [dx, dy] of DIRECTIONS) {
        scored.push(evaluateCandidate(
          {x: seed.x + dx * step, y: seed.y + dy * step},
          seed.angle, rect, province, config, neighbours,
        ));
      }
    }
  }
  scored.sort((a, b) => a.cost - b.cost || a.x - b.x || a.y - b.y);
  const kept = [];
  const seen = new Set();
  const add = (candidate) => {
    if (kept.length >= config.topK) return;
    const key = `${Math.round(candidate.x * 2)}:${Math.round(candidate.y * 2)}:${candidate.angle}`;
    if (seen.has(key)) return;
    seen.add(key);
    kept.push(candidate);
  };
  // 邻居感知排序：把「不与其它标签初始占位相撞」的候选排前面。旧逻辑
  // 里近点名额全被 Polylabel 附近一簇互相等价的点吃光（它们恰好都撞
  // 同一个邻居），连续微调环里明明有解的点反而进不了 topK。惩罚只用于
  // 排序，不写回 cost —— 联合避让会自己实时算碰撞。
  const rankNeighbours = options.rankNeighbours ?? [];
  const penalty = new Map();
  if (rankNeighbours.length) {
    for (const candidate of scored) {
      const r = {
        x: candidate.x, y: candidate.y,
        width: candidate.width, height: candidate.height, angle: candidate.angle,
      };
      let hits = 0;
      for (const other of rankNeighbours) {
        if (G.rectsOverlap(r, other, config.minGap / 2)) hits += 1;
      }
      penalty.set(candidate, hits * 10000000);
    }
  }
  const ranked = rankNeighbours.length
    ? [...scored].sort((a, b) =>
        (penalty.get(a) - penalty.get(b)) ||
        (a.cost - b.cost) || a.x - b.x || a.y - b.y)
    : scored;
  // 「最优近点」一小撮 + 固定距离档各取几名。分档不再按全局 maxDist
  // 均分（那会把 0~24px 挤成两三个名额），而是保证 0~32px 的连续微调
  // 区间有足够代表；64/96px 仍留少量兜底，真无近处解时才用得上。
  const nearQuota = Math.ceil(config.topK / 4);
  for (const candidate of ranked) {
    if (kept.length >= nearQuota) break;
    add(candidate);
  }
  const bands = config.distanceBands ?? [8, 16, 24, 32, 48, 64, 96, Infinity];
  const perBand = Math.max(1, Math.ceil((config.topK - nearQuota) / bands.length));
  let lo = 0;
  for (const hi of bands) {
    let taken = 0;
    for (const candidate of ranked) {
      if (taken >= perBand) break;
      if (candidate.distToPole < lo || candidate.distToPole >= hi) continue;
      const before = kept.length;
      add(candidate);
      if (kept.length > before) taken += 1;
    }
    lo = hi;
  }
  for (const candidate of ranked) {
    if (kept.length >= config.topK) break;
    add(candidate);
  }
  return kept;
};

/**
 * 布局一组标签。labels = [{id, rank, text, rect:{width,height,lines}}]。
 * 固定字号：rect 由调用方按当前标尺算好，本函数不存在缩小字号分支。
 */
export const buildLayout = ({provinces, labels, config: raw, avoidCollisions = true}) => {
  const config = {...DEFAULT_CONFIG, ...(raw ?? {})};
  const byId = new Map(provinces.map((p) => [p.id, p]));
  const usable = labels.filter((label) => byId.has(label.id));
  // 片尾多标签同屏：用「各标签在自己 Polylabel 处的矩形」近似初始占位，
  // 让候选生成阶段就知道谁会跟谁挤，并启用 6~30px 连续微调环。
  // 单府解说同帧只有一个读数，不生成微调环、不做邻居避让，落位与
  // 性能都保持原样。
  const joint = avoidCollisions && usable.length > 1;
  const initialRects = joint
    ? usable.map((label) => {
        const pole = byId.get(label.id).pole;
        return {
          x: pole.x, y: pole.y,
          width: label.rect.width, height: label.rect.height, angle: 0,
        };
      })
    : [];
  const sets = usable.map((label, i) =>
    buildCandidateSet(
      byId.get(label.id), label.rect, config, [],
      {
        fineRing: joint,
        rankNeighbours: initialRects.filter((_, j) => j !== i),
      },
    ),
  );
  // 初值：各自代价最低的候选。
  let placed = sets.map((set) => set[0] ?? null);
  const rectOf = (c) => ({
    x: c.x, y: c.y, width: c.width, height: c.height, angle: c.angle,
  });
  // 联合避让：坐标下降，每次让一个标签在**自己的候选集**里换到全局最优，
  // 其余标签固定；多轮后收敛，避免「只挪一个」解不开的密集小府。
  for (let round = 0; avoidCollisions && round < config.maxRounds; round += 1) {
    let changed = false;
    for (let i = 0; i < placed.length; i += 1) {
      if (!placed[i] || !sets[i].length) continue;
      const others = placed.filter((_, j) => j !== i && placed[j]).map(rectOf);
      let best = placed[i];
      let bestScore = Infinity;
      for (const candidate of sets[i]) {
        let collisions = 0;
        for (const other of others) {
          if (G.rectsOverlap(rectOf(candidate), other, config.minGap / 2)) collisions += 1;
        }
        const score = candidate.cost + collisions * 10000000;
        if (score < bestScore - 1e-9) {
          bestScore = score;
          best = candidate;
        }
      }
      if (best !== placed[i]) {
        placed[i] = best;
        changed = true;
      }
    }
    if (!changed) break;
  }

  // 冲突对联合枚举：坐标下降一次只挪一个标签，密集小府可能锁死 ——
  // A 让开 B 就撞 C，而 C 自己换个候选就能让开，却没机会动。
  // 这里让一对冲突标签**同时**在自己的候选集里换位置，直接以「与其它
  // 所有标签的冲突数 + 各自代价」为目标，解开单标签下降解不开的结。
  if (avoidCollisions) {
    const pairsOf = () => {
      const pairs = [];
      for (let i = 0; i < placed.length; i += 1) {
        for (let j = i + 1; j < placed.length; j += 1) {
          if (placed[i] && placed[j] &&
              G.rectsOverlap(rectOf(placed[i]), rectOf(placed[j]), config.minGap / 2)) {
            pairs.push([i, j]);
          }
        }
      }
      return pairs;
    };
    for (let pass = 0; pass < 4; pass += 1) {
      const pairs = pairsOf();
      if (!pairs.length) break;
      let improved = false;
      for (const [i, j] of pairs.slice(0, 12)) {
        const others = placed
          .filter((_, k) => k !== i && k !== j && placed[k])
          .map(rectOf);
        let bestA = null;
        let bestB = null;
        let bestScore = Infinity;
        for (const a of sets[i]) {
          for (const b of sets[j]) {
            if (G.rectsOverlap(rectOf(a), rectOf(b), config.minGap / 2)) continue;
            let bad = 0;
            for (const other of others) {
              if (G.rectsOverlap(rectOf(a), other, config.minGap / 2)) bad += 1;
              if (G.rectsOverlap(rectOf(b), other, config.minGap / 2)) bad += 1;
            }
            const score = bad * 10000000 + a.cost + b.cost;
            if (score < bestScore - 1e-9) {
              bestScore = score;
              bestA = a;
              bestB = b;
            }
          }
        }
        if (bestA && bestB && (bestA !== placed[i] || bestB !== placed[j])) {
          placed[i] = bestA;
          placed[j] = bestB;
          improved = true;
        }
      }
      if (!improved) break;
    }

    // 仍解不开时，对「冲突连通分量」做一次联合枚举：分量内所有标签
    // 同时换候选，分量外成员固定。分支限界（候选按代价升序、累加代价
    // 超过当前最优即剪枝）+ 节点预算，避免密集区退化成 16ⁿ 全枚举。
    const adjacency = placed.map(() => new Set());
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        if (placed[i] && placed[j] &&
            G.rectsOverlap(rectOf(placed[i]), rectOf(placed[j]), config.minGap / 2)) {
          adjacency[i].add(j);
          adjacency[j].add(i);
        }
      }
    }
    const visited = new Set();
    for (let seed = 0; seed < placed.length; seed += 1) {
      if (visited.has(seed) || adjacency[seed].size === 0) continue;
      const component = [];
      const queue = [seed];
      visited.add(seed);
      while (queue.length) {
        const node = queue.shift();
        component.push(node);
        for (const next of adjacency[node]) {
          if (!visited.has(next)) {
            visited.add(next);
            queue.push(next);
          }
        }
      }
      if (component.length < 2 || component.length > 8) continue;
      const outside = placed
        .filter((_, k) => !component.includes(k) && placed[k])
        .map(rectOf);
      // set 已按「近点 + 距离分档」分层保留，整组都参与枚举；
      // 按 cost 排序只为让分支限界早点找到较优上界，不再截断。
      const ordered = component.map((k) =>
        [...(sets[k] ?? [])].sort((a, b) => a.cost - b.cost),
      );
      let budget = 300000;
      let bestCombo = null;
      let bestScore = Infinity;
      const chosen = [];
      const dfs = (depth, accCost) => {
        if (budget <= 0 || accCost >= bestScore) return;
        budget -= 1;
        if (depth === component.length) {
          bestScore = accCost;
          bestCombo = chosen.slice();
          return;
        }
        for (const candidate of ordered[depth]) {
          const rect = rectOf(candidate);
          let ok = true;
          for (let d = 0; d < depth; d += 1) {
            if (G.rectsOverlap(rect, rectOf(chosen[d]), config.minGap / 2)) {
              ok = false;
              break;
            }
          }
          if (ok) {
            for (const other of outside) {
              if (G.rectsOverlap(rect, other, config.minGap / 2)) {
                ok = false;
                break;
              }
            }
          }
          if (!ok) continue;
          chosen.push(candidate);
          dfs(depth + 1, accCost + candidate.cost);
          chosen.pop();
        }
      };
      dfs(0, 0);
      if (bestCombo) {
        component.forEach((k, index) => {
          placed[k] = bestCombo[index];
        });
      }
    }
  }

  let collisions = 0;
  for (let i = 0; avoidCollisions && i < placed.length; i += 1) {
    for (let j = i + 1; j < placed.length; j += 1) {
      if (placed[i] && placed[j] &&
          G.rectsOverlap(rectOf(placed[i]), rectOf(placed[j]), config.minGap / 2)) {
        collisions += 1;
      }
    }
  }
  const items = usable.map((label, i) => {
    const c = placed[i];
    if (!c) {
      return {
        ...label,
        x: byId.get(label.id).pole.x,
        y: byId.get(label.id).pole.y,
        angle: 0,
        mode: 'manual',
        outsideArea: rectArea(label.rect),
        clearanceOk: false,
        centerInside: true,
        shiftPx: 0,
      };
    }
    return {
      id: label.id,
      rank: label.rank,
      text: label.text,
      width: c.width,
      height: c.height,
      x: c.x,
      y: c.y,
      angle: c.angle,
      mode: c.mode,
      outsideArea: +c.outsideArea.toFixed(2),
      overflowRatio: +c.overflowRatio.toFixed(4),
      clearanceOk: c.clearanceOk,
      centerInside: c.centerInside,
      cornersInside: c.coverage.cornersInside,
      warnings: c.warnings ?? [],
      shiftPx: +Math.hypot(
        c.x - byId.get(label.id).pole.x,
        c.y - byId.get(label.id).pole.y,
      ).toFixed(2),
      lines: label.rect.lines,
    };
  });
  const needsManual = items.filter((i) => i.mode === 'manual').length;
  return {
    items,
    stats: {
      count: items.length,
      inside: items.filter((i) => i.mode === 'inside').length,
      overflow: items.filter((i) => i.mode === 'overflow').length,
      needsManual,
      collisions,
      outsideCenter: items.filter((i) => i.centerInside === false).length,
      maxShiftPx: +Math.max(0, ...items.map((i) => i.shiftPx)).toFixed(2),
      maxOutsideArea: +Math.max(0, ...items.map((i) => i.outsideArea)).toFixed(2),
      fontSizeSet: [...new Set(usable.flatMap((l) => l.rect.lines.map((line) => line.fontSize)))],
    },
  };
};
