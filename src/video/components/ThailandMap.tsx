import React, {useMemo} from 'react';
import {geoPath} from 'd3-geo';
import {interpolate, spring, useCurrentFrame, useVideoConfig} from 'remotion';
import type {ProjectData, RankingDatum, ThailandGeoJson} from '../../types';
import {theme} from '../../config/theme';
import {createProjection} from '../../framing/resolveViewport';
import type {FramingRect, FramingViewport} from '../../framing/resolveViewport';
import {
  LABEL_HALO,
  applyLabelOffset,
  buildLabelText,
  formatRankLabel,
  normalizeHideFinaleValues,
  normalizeLabelOffsetMap,
  placeLabel,
  resolveLabelLayout,
  visibleLabelLines,
} from '../layout/labelPlacement';
import type {LabelRect} from '../layout/labelPlacement';
import {
  SMART_FONT_FAMILY,
  SMART_FONT_WEIGHT,
  normalizeSmartLabels,
  normalizeSmartLabelLayout,
  pickSmartViewport,
  smartStageOf,
} from '../layout/smartLabelLayout';
import {ensureKanitFonts} from '../fonts';

type Props = {
  geojson: ThailandGeoJson;
  project: ProjectData;
  /**
   * Every ranked province, with both beats of its readout: `revealAt` (its name
   * starts being voiced) and `hideAt` (its line ends). The list is the *whole*
   * ranking, not "what has been announced so far" — placement must not change
   * when a higher rank joins, and the closing shot needs the complete set.
   */
  readouts: {datum: RankingDatum; revealAt: number; hideAt: number}[];
  active?: RankingDatum;
  /** Frame the highlight animation starts — the instant the province is named. */
  revealStart: number;
  /**
   * Frame every readout comes back **together**: the instant the last line has
   * been spoken, plus one silent beat (`timeline.finaleAt`). The pause is what
   * keeps the closing shot from blinking — the readouts leave, the map holds
   * empty, then the complete ranking settles back in.
   */
  allAt: number;
  /**
   * Static viewport resolved once for the whole video. The map never re-derives
   * centre/zoom per frame, so the camera is identical in every frame.
   */
  framing: FramingViewport;
};

/**
 * Frames a readout takes to fade away once its line has been spoken. Short and
 * linear on purpose: the narration has already moved on, so the numbers must not
 * linger over the next province.
 */
const LABEL_FADE_OUT_FRAMES = 8;

/** Ranking ids and GeoJSON ids are matched on a normalised key, never on names. */
const idKey = (value: unknown) => String(value ?? '').trim().toUpperCase();

/**
 * Fill for a revealed province: the ten-hue rank colour scale (1 → 10),
 * clamped so a ranking longer than the scale reuses the last colour instead
 * of going undefined. Colour, not opacity, carries the rank — the scale stays
 * readable on the light basemap. Ranks 1-2 are the user-chosen accent oranges.
 */
const fillForRank = (rank: number): string =>
  theme.rankFill[Math.min(rank, theme.rankFill.length) - 1] ?? theme.rankFallbackFill;

/**
 * The rank readout is plain text, so it has to survive on top of both the sea and
 * a filled province. A white halo (stroke painted under the fill) does that
 * without bringing back a card: `paintOrder: stroke` keeps the glyph shape crisp
 * while the stroke acts as an outline, exactly like a subtitle on a photo.
 */
const HALO = {
  stroke: LABEL_HALO.color,
  strokeWidth: LABEL_HALO.width,
  strokeLinejoin: 'round' as const,
  paintOrder: 'stroke' as const,
};

/**
 * Baselines and font sizes come straight from `labelPlacement` — the same module
 * the server-side audit and the web preview read, so the three never drift apart.
 * 第一行是两位排名编号（2026-12-07 起去掉英文 NO 与点号前缀），委托共享函数
 * formatRankLabel，与 buildLabelText / 服务端预览同一份口径；TTS 播报不走这里。
 */
const rankLabel = (rank: number): string => formatRankLabel(rank);

export const ThailandMap: React.FC<Props> = ({geojson, project, readouts, active, revealStart, allAt, framing}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  // 显示列只影响读数：给出真正要画的行、每行的基线/字号，以及随行数变高的
  // 文字块（交给 placeLabel 做边界与避让）。默认三列时与改动前完全一致。
  const labelLayout = useMemo(
    () => resolveLabelLayout(project.displayColumns, project.labelScale),
    [project.displayColumns, project.labelScale],
  );
  // 片尾整体图「不显示数值」开关：只认布尔，缺省 false（逐帧不变）。
  // 它只过滤下面「画哪几行文字」，不碰 labelLayout / placements —— 编号与
  // 府名仍落在同一像素，逐个解说段也不会跳位。
  const hideFinaleValues = normalizeHideFinaleValues(project.hideFinaleValues);
  // 智能府级标签（两阶段）。开关关闭时下面全部为 null，绘制走原路径，
  // 逐帧不变；打开时只加载服务端算好的布局，不在渲染端重跑几何搜索。
  const smartOn = normalizeSmartLabels(project.smartLabels);
  const smartLayout = useMemo(
    () => (smartOn ? normalizeSmartLabelLayout(project.smartLabelLayout) : null),
    [smartOn, project.smartLabelLayout],
  );
  if (smartOn) {
    // 只在新引擎路径加载 Kanit：度量（服务端 TTF）与出片（这里）用同一份
    // 字形。开关关闭时不注册 @font-face，标题与读数保持原字体。
    ensureKanitFonts();
  }
  const smartViewport = useMemo(
    () => (smartLayout ? pickSmartViewport(smartLayout.viewports, framing) : null),
    [smartLayout, framing],
  );
  const projection = useMemo(() => createProjection(framing), [framing]);
  const path = useMemo(() => geoPath(projection), [projection]);
  const byId = useMemo(
    () => new Map(project.rankings.map((ranking) => [idKey(ranking.provinceId), ranking])),
    [project.rankings],
  );
  // 填充色只跟「已经念到」有关：解说走到第几府，地图就点亮到第几府。读数的
  // 显隐另外算（解说结束就淡出、全部说完再一起回来），两者不再共用一份列表。
  const litIdSet = useMemo(
    () =>
      new Set(
        readouts
          .filter(({revealAt}) => frame >= revealAt)
          .map(({datum}) => idKey(datum.provinceId)),
      ),
    [readouts, frame],
  );
  const renderedFeatures = useMemo(() => geojson.features.map((feature) => ({
    feature,
    id: idKey(feature.properties.provinceId),
    path: path(feature) ?? '',
    center: path.centroid(feature),
    bounds: path.bounds(feature) as [[number, number], [number, number]],
  })), [geojson.features, path]);
  const activeProgress = active ? spring({frame: frame-revealStart, fps, config: {damping: 15, stiffness: 130}}) : 0;
  const activeFeature = active
    ? renderedFeatures.find((feature) => feature.id === idKey(active.provinceId))
    : undefined;
  // The readout **sits on the province itself**, not in a floating card outside
  // it: centred lines (default rank / Thai name / value; the display-column
  // picker can insert an English-name line) whose horizontal middle is the
  // province's own centre, and whose **name line (or the value line when no name
  // is shown) is centred vertically on the province centre** (`block top =
  // province centre − anchorY`, where resolveLabelLayout derives anchorY from the
  // lines actually shown; it is 47.55 for the default three lines). This is the
  // old 'Thai-name centre = province centre' rule generalised to a multi-select
  // display: align the most recognisable line, never the block geometric centre.
  // That alignment is the one rule placement never breaks: a
  // province too small for the block (Bangkok is 83x56px against a 92px block)
  // spills evenly above and below its centre instead of being shoved down into
  // the sea. The block only moves when the province is too close to a core-rect
  // inside), when the platform's right-hand action rail would cover it (minimum
  // horizontal shift), or when a resident neighbour's block already occupies the
  // spot (up to one block height, smallest shift that clears).
  //
  // Placement depends only on the static viewport and the province geometry, so
  // it is computed once per frame from the static inputs — the readouts cannot
  // jitter, and a readout keeps the exact same spot from the moment it appears to
  // the last frame. Blocks are placed in **rank order**, not reveal order: the
  // narration counts down (5 → 1) while the server-side safe-area audit walks the
  // ranking (1 → 10), so rank order is the only sequence both sides agree on.
  //
  // A manual offset (dragged in the web preview) is layered on top of the
  // automatic result, never instead of it: the block is still centred on the
  // province first, then nudged by the recorded (dx, dy). Offsets outside
  // `MAX_MANUAL_OFFSET_PX` are dropped by `applyLabelOffset`, so a wild drag in
  // the preview can never survive into the MP4 — it falls back to auto layout.
  const manualOffsets = useMemo(
    () => normalizeLabelOffsetMap(project.labelOffsets),
    [project.labelOffsets],
  );
  const placements = useMemo(() => {
    const byIdFeature = new Map(renderedFeatures.map((feature) => [feature.id, feature]));
    const result = new Map<string, ReturnType<typeof placeLabel>>();
    const occupied: LabelRect[] = [];
    const inRankOrder = [...readouts].sort((a, b) => a.datum.rank - b.datum.rank);
    for (const {datum} of inRankOrder) {
      const key = idKey(datum.provinceId);
      const feature = byIdFeature.get(key);
      if (!feature) continue;
      // The avoidance skeleton is built from **automatic** rects only, then the
      // manual nudge is layered on: dragging one readout must not push its
      // neighbours around (a collision the user creates is reported by the
      // audit, not silently resolved by moving somebody else).
      const auto = placeLabel({
        bounds: {
          x0: feature.bounds[0][0],
          y0: feature.bounds[0][1],
          x1: feature.bounds[1][0],
          y1: feature.bounds[1][1],
        },
        panelBounds: framing.labelRect,
        keepOut: framing.keepOutRect ?? null,
        occupied,
        box: labelLayout.box,
        // 对齐锚点 = 名字行（无名字则数值行）的视觉中心：显示列怎么勾，
        // 压在府中心的始终是目标行，而不是文字块的几何中心。默认三行与历史一致。
        anchorY: labelLayout.anchorY,
        // 落位参考矩形固定 1×：字号倍率只放大文字，不参与边界收进 / 避让，
        // 否则倍率一大读数会被推离府中心。避让占位也用同一份参考矩形。
        hitBox: labelLayout.hitBox,
        hitAnchorY: labelLayout.hitAnchorY,
      });
      occupied.push(auto.hitRect);
      const placement = applyLabelOffset(auto, manualOffsets[key]);
      result.set(key, placement);
    }
    return result;
  }, [readouts, renderedFeatures, framing, manualOffsets, labelLayout]);

  return <svg
    viewBox={`0 0 ${framing.stage.width} ${framing.stage.height}`}
    width={framing.stage.width}
    height={framing.stage.height}
    style={{overflow: 'hidden'}}
  >
    <g>
      {renderedFeatures.map(({id, path: featurePath}) => {
        const datum = byId.get(id);
        const lit = litIdSet.has(id) && datum !== undefined;
        const isActive = active !== undefined && idKey(active.provinceId) === id;
        // Land is white on a bright sea; every province keeps a hairline border
        // so the country never reads as one blank shape. Revealed provinces get
        // a white border instead, which separates two touching rank colours.
        const fill = lit ? fillForRank(datum.rank) : theme.provinceBase;
        const stroke = isActive
          ? theme.accentInk
          : lit
            ? theme.provinceEdge
            : theme.provinceBorder;
        return <path key={id} d={featurePath} fill={fill} fillOpacity={1} stroke={stroke} strokeOpacity={lit ? 0.95 : 0.85} strokeWidth={isActive ? 3.2 : 1.15} />;
      })}
    </g>
    {activeFeature ? <path d={activeFeature.path} fill="none" stroke={theme.accent} strokeWidth="10" strokeOpacity={0.2 * activeProgress} /> : null}
    {/* Readout lifetime: a province's numbers sit on it only while its own line
        is being voiced, then they fade away — the narration stays on one place
        at a time. Once the last line is spoken (`allAt`) the whole ranking comes
        back in one go and stays for the closing hold. Positions themselves come
        from the rank-ordered placement map, so a readout that leaves and returns
        lands on the exact same pixels. */}
    {readouts.map(({datum, revealAt, hideAt}) => {
      const key = idKey(datum.provinceId);
      const placement = placements.get(key);
      if (!placement) return null;
      // Finished narration: every readout re-enters together, ranked province by
      // ranked province, so the closing shot is the complete ranking. The entry
      // starts one silent beat after the last fade (`allAt = finalStart + pause`)
      // and uses a softer spring than the per-province pop, so the whole set
      // settles in instead of snapping back the frame after it vanished.
      const inFinale = frame >= allAt;
      let opacity: number;
      if (inFinale) {
        opacity = spring({frame: frame - allAt, fps, config: {damping: 20, stiffness: 85}});
      } else {
        if (frame < revealAt) return null;
        const enter = spring({frame: frame - revealAt, fps, config: {damping: 15, stiffness: 130}});
        // The fade ends on `hideAt` — for the last province that is `finalStart`,
        // a whole pause before the finale entry, so the map goes quiet in
        // between instead of blinking from 0 to 1 within a frame.
        const leave = interpolate(frame, [hideAt - LABEL_FADE_OUT_FRAMES, hideAt], [1, 0], {
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        });
        opacity = Math.min(1, enter) * leave;
      }
      if (opacity <= 0.001) return null;
      // 智能标签路径：服务端算好的矩形 + 经纬度锚点。锚点每帧按当前镜头
      // 投影，文字跟着地图走；矩形尺寸与行基线都来自真实字形度量，
      // 隐藏的列根本不在 lines 里（不占宽也不占高）。片尾用 finale 那份
      // 布局（隐藏数值时只剩两位编号），逐个解说说 solo 那份。
      const smartItem = smartViewport
        ? smartStageOf(smartViewport, inFinale).items.find(
            (item) => idKey(item.provinceId ?? item.id) === key,
          )
        : null;
      if (smartItem?.geoAnchor) {
        const point = projection(smartItem.geoAnchor as [number, number]);
        if (point) {
          const cx = point[0];
          const cy = point[1];
          const top = cy - smartItem.height / 2;
          const degrees = smartItem.angle * 180 / Math.PI;
          return <g key={key} opacity={opacity} textAnchor="middle"
            transform={degrees ? `rotate(${degrees} ${cx} ${cy})` : undefined}>
            {smartItem.lines.map((line, index) => <text key={`${line.key}-${index}`}
              x={cx} y={top + line.baseline}
              fill={theme.readoutInk} fontSize={line.fontSize}
              fontFamily={SMART_FONT_FAMILY} fontWeight={SMART_FONT_WEIGHT}
              letterSpacing={line.key === 'rank' ? '2' : undefined}
              {...HALO}>{line.text}</text>)}
          </g>;
        }
      }
      // The block's horizontal middle — the province centre unless the rail or a
      // core-rect edge forced a shift. Every line is centred on it, and the block's
      // visual centre sits on the province centre (default: the Thai-name line).
      const textX = placement.panel[0] + labelLayout.box.width / 2;
      const textY = placement.panel[1];
      // 每行文本与服务端 `/api/framing/preview` 用同一个 `buildLabelText`：
      // 行级单位优先、项目级单位兜底，「数值 / 单位」两个开关独立生效。
      const lineText = buildLabelText(datum, project.displayColumns, project.unit);
      return <g key={key} opacity={opacity} textAnchor="middle">
        {/* 片尾整体图：开关打开时隐去数值 / 单位共用的 value 行，只留编号与
            府名做定位。visibleLabelLines 保持其余行的原顺序 / 原 baseline，
            落位与上屏时机都不变；逐个解说段（inFinale=false）逐帧一致。 */}
        {visibleLabelLines(labelLayout.lines, inFinale, hideFinaleValues).map((line) => {
          // 第一行的两位编号与预览端 `buildLabelText` 同口径；保留本函数让
          // 渲染端仍自带这份文案，不依赖服务端下发的文本内容。
          const value = line.key === 'rank' ? rankLabel(datum.rank) : lineText[line.key];
          if (!value) return null;
          return <text key={line.key}
            x={textX} y={textY + line.baseline}
            fill={theme.readoutInk} fontSize={line.fontSize} fontWeight="700"
            letterSpacing={line.key === 'rank' ? '2' : undefined}
            {...HALO}>{value}</text>;
        })}
      </g>;
    })}
  </svg>;
};
