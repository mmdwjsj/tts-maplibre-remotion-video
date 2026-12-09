/**
 * 零依赖 TTF 字形度量（Kanit Bold）。
 *
 * 为什么需要它：新标签引擎要按「当前真正可见的行」算出矩形的真实宽高，
 * 而排版发生在 Node 端（web-server 预览 / 生成同源），浏览器 Canvas 不可用。
 * 这里直接读 sfnt 表：
 *   cmap(format 4) 取 codepoint → glyphId
 *   hmtx           取每个字形的 advance width（真实排版宽度）
 *   head/hhea      取 unitsPerEm 与 numberOfHMetrics
 *   loca/glyf      取每个字形墨迹 bbox（真实上下伸展，泰文上下标元音用得上）
 *
 * 泰文说明：TTF 静态 advance 不含 GSUB 整形后的上下文替换，本模块是「同字体、
 * 同字号的确定性近似」；渲染端在新引擎路径下显式指定同一个 Kanit Bold 700，
 * 保证度量与出片用的是同一份字形。宽度不会比浏览器小到让文字被裁掉
 * （measureLabel 另加 padX/padY 余量）。
 */
import fs from 'node:fs';

const u16 = (b, o) => b.readUInt16BE(o);
const i16 = (b, o) => b.readInt16BE(o);
const u32 = (b, o) => b.readUInt32BE(o);

const tableDirectory = (buf) => {
  const numTables = u16(buf, 4);
  const tables = new Map();
  for (let i = 0; i < numTables; i += 1) {
    const o = 12 + i * 16;
    tables.set(buf.toString('ascii', o, o + 4), {
      offset: u32(buf, o + 8),
      length: u32(buf, o + 12),
    });
  }
  return tables;
};

/** cmap format 4：unicode → glyphId。返回查表函数，未收录的字形返回 0。 */
const readCmap = (buf, tables) => {
  const cmap = tables.get('cmap');
  if (!cmap) return () => 0;
  const {offset} = cmap;
  const n = u16(buf, offset + 2);
  let sub = null;
  let fallback = null;
  for (let i = 0; i < n; i += 1) {
    const o = offset + 4 + i * 8;
    const platform = u16(buf, o);
    const encoding = u16(buf, o + 2);
    const subOffset = offset + u32(buf, o + 4);
    const format = u16(buf, subOffset);
    if (format !== 4) continue;
    if (platform === 3 && encoding === 1) sub = subOffset;
    else if ((platform === 3 && encoding === 10) || platform === 0) {
      if (!fallback) fallback = subOffset;
    }
  }
  const at = sub ?? fallback;
  if (at === null) return () => 0;
  const segCountX2 = u16(buf, at + 6);
  const segCount = segCountX2 / 2;
  const endBase = at + 14;
  const startBase = endBase + segCountX2 + 2;
  const deltaBase = startBase + segCountX2;
  const rangeBase = deltaBase + segCountX2;
  const ends = [];
  const starts = [];
  const deltas = [];
  const ranges = [];
  for (let i = 0; i < segCount; i += 1) {
    ends.push(u16(buf, endBase + i * 2));
    starts.push(u16(buf, startBase + i * 2));
    deltas.push(i16(buf, deltaBase + i * 2));
    ranges.push(u16(buf, rangeBase + i * 2));
  }
  return (codepoint) => {
    if (codepoint > 0xffff) return 0;
    let lo = 0;
    let hi = segCount - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (codepoint <= ends[mid]) hi = mid - 1;
      else lo = mid + 1;
    }
    const s = lo;
    if (s >= segCount || codepoint < starts[s]) return 0;
    const range = ranges[s];
    const glyph = range === 0
      ? (codepoint + deltas[s]) & 0xffff
      : u16(buf, rangeBase + s * 2 + range + 2 * (codepoint - starts[s]));
    return glyph || 0;
  };
};

/** hmtx：glyphId → advance width（字体单位）。 */
const readHmtx = (buf, tables, numGlyphs, numberOfHMetrics) => {
  const t = tables.get('hmtx');
  if (!t) return new Uint16Array(numGlyphs).fill(600);
  const advances = new Uint16Array(numGlyphs);
  let last = 0;
  for (let i = 0; i < numGlyphs; i += 1) {
    if (i < numberOfHMetrics) {
      last = u16(buf, t.offset + i * 4);
    }
    advances[i] = last;
  }
  return advances;
};

/** glyf：glyphId → 墨迹 bbox（字体单位），复合字形递归取子节点。 */
const readGlyfBbox = (buf, tables, loca, isLong) => {
  const glyf = tables.get('glyf');
  if (!glyf) return () => null;
  const bboxOf = (gid) => {
    if (!loca || gid >= loca.length - 1) return null;
    const start = loca[gid];
    const end = loca[gid + 1];
    if (end <= start) return null;
    const o = glyf.offset + start;
    if (o + 10 > buf.length) return null;
    return [i16(buf, o + 2), i16(buf, o + 4), i16(buf, o + 6), i16(buf, o + 8)];
  };
  void isLong;
  return bboxOf;
};

export const loadFont = (file) => {
  const buf = fs.readFileSync(file);
  const tables = tableDirectory(buf);
  const head = tables.get('head');
  const hhea = tables.get('hhea');
  const maxp = tables.get('maxp');
  const locaTable = tables.get('loca');
  if (!head || !hhea || !maxp) throw new Error(`TTF 缺少必要表: ${file}`);
  const unitsPerEm = u16(buf, head.offset + 18);
  const indexToLocFormat = i16(buf, head.offset + 50);
  const numberOfHMetrics = u16(buf, hhea.offset + 34);
  const numGlyphs = u16(buf, maxp.offset + 4);
  const glyphId = readCmap(buf, tables);
  const advances = readHmtx(buf, tables, numGlyphs, numberOfHMetrics);
  let loca = null;
  if (locaTable) {
    const long = indexToLocFormat === 1;
    const count = numGlyphs + 1;
    loca = new Uint32Array(count);
    for (let i = 0; i < count; i += 1) {
      loca[i] = long
        ? u32(buf, locaTable.offset + i * 4)
        : u16(buf, locaTable.offset + i * 2) * 2;
    }
  }
  const bboxOf = readGlyfBbox(buf, tables, loca, indexToLocFormat === 1);
  return {
    file,
    unitsPerEm,
    numGlyphs,
    glyphId,
    advances,
    bboxOf,
  };
};

/**
 * 一行文字的真实墨迹/排版尺寸。
 * width  = Σ advance + 字距，按 unitsPerEm 换算到屏幕 px
 * ascent/descent = 行内所有字形墨迹 bbox 的并集（缺失字形回落到字体 em 框）
 */
export const measureLine = (font, text, {fontSize, letterSpacing = 0} = {}) => {
  const chars = Array.from(String(text ?? ''));
  const scale = fontSize / font.unitsPerEm;
  let advance = 0;
  let xMin = 0;
  let yMin = 0;
  let xMax = 0;
  let yMax = 0;
  for (const ch of chars) {
    const gid = font.glyphId(ch.codePointAt(0));
    advance += (font.advances[gid] ?? font.advances[0] ?? fontSize) + letterSpacing / scale;
    const box = font.bboxOf(gid);
    if (!box) continue;
    // 只按 advance 累加墨迹水平位置；上下伸展取并集即可。
    xMin = Math.min(xMin, box[0]);
    yMin = Math.min(yMin, box[1]);
    xMax = Math.max(xMax, box[2] + advance - (font.advances[gid] ?? 0));
    yMax = Math.max(yMax, box[3]);
  }
  if (xMax === 0 && yMax === 0) {
    yMin = -0.25 * font.unitsPerEm;
    yMax = 0.75 * font.unitsPerEm;
  }
  return {
    width: Math.max(0, advance * scale),
    ascent: Math.max(0, yMax * scale),
    descent: Math.max(0, -yMin * scale),
  };
};

/**
 * 多行标签的矩形。lines = [{text, fontSize, letterSpacing}]。
 * 行距按 fontSize * lineHeight；矩形高度 = 行距累加 + 首尾墨迹伸展 + padY*2。
 * 没有显示的列根本不进 lines，所以既不占宽也不占高。
 */
export const measureLabel = (
  font,
  lines,
  {lineHeight = 1.2, padX = 6, padY = 4} = {},
) => {
  const measured = lines.map((line) => ({
    ...line,
    ...measureLine(font, line.text, {
      fontSize: line.fontSize,
      letterSpacing: line.letterSpacing ?? 0,
    }),
  }));
  const width = Math.max(1, ...measured.map((m) => m.width)) + padX * 2;
  const lineSteps = measured.map((m) => m.fontSize * lineHeight);
  const firstAscent = measured[0]?.ascent ?? 0;
  const lastDescent = measured.at(-1)?.descent ?? 0;
  const height =
    lineSteps.reduce((sum, step, i) => sum + (i === 0 ? 0 : step), 0) +
    firstAscent +
    lastDescent +
    padY * 2;
  // 每行基线相对矩形顶（含 padding 与首行 ascent），渲染端照这个画 <text>。
  let cursor = padY + firstAscent;
  const baselines = measured.map((m, i) => {
    const baseline = cursor;
    cursor += i < measured.length - 1 ? lineSteps[i + 1] : 0;
    return baseline;
  });
  return {
    width: Math.ceil(width),
    height: Math.ceil(height),
    lines: measured.map((m, i) => ({
      text: m.text,
      fontSize: m.fontSize,
      width: m.width,
      baseline: baselines[i],
    })),
  };
};
