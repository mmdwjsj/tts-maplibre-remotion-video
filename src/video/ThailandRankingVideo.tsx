import React, { useMemo } from "react";
import {
  AbsoluteFill,
  Audio,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import geoData from "../data/thailand-provinces.geo.json";
import type { ProjectData, RankingDatum, ThailandGeoJson } from "../types";
import {
  buildTimeline,
  findRevealedSegmentIndex,
} from "../timeline/buildTimeline";
import { theme } from "../config/theme";
import "./fonts";
import { ThailandMap } from "./components/ThailandMap";
import { SafeAreaOverlay } from "./components/SafeAreaOverlay";
import {
  POSTSCRIPT_HALO_WIDTH,
  POSTSCRIPT_SIDE_PADDING,
  TITLE_COLORS,
  TITLE_SIDE_PADDING,
  resolveTitleLayout,
} from "./layout/titleLayout";
import {
  MAP_STAGE,
  applyCountryOverflow,
  blendViewport,
  resolveViewport,
} from "../framing/resolveViewport";
import {
  DEFAULT_ZONE_RATIO,
  QUAD_ZONE_IDS,
  buildCameraShots,
  cameraStateAtFrame,
  defaultZoneRects,
  parseZoneRatio,
  sanitizeZoneRects,
  zoneViewport,
} from "../framing/quadCamera";
import {
  DEFAULT_SAFE_AREA_CONFIG,
  isDebugOverlayEnabled,
  resolveSafeArea,
} from "../safearea/safeArea";
import type { SafeRect } from "../safearea/safeArea";

// The layout is authored on a 1080x1920 portrait canvas and then uniformly
// scaled, so square and landscape compositions stay proportional instead of
// breaking the absolute positioning.
const DESIGN_WIDTH = 1080;
const DESIGN_HEIGHT = 1920;

// The map is the bottom layer and fills the entire canvas — `MAP_STAGE` is the
// container size in SVG user units, so the resolved viewport is always computed
// against the real container. Header and footer float above it.
//
// 2026-12-01：标题从单行 `<h1>` 改为「头 / 核心 / 次级」三行，压在一条
// 白色条带上（默认 40% 不透明度，2026-12-03 起网页可调；条带宽 = 整个屏幕
// 宽、高 = 三行实际内容高），条带下方另有三行
// 右对齐附言（不在条带上）。三行与附言都可空、空行不占位；每行右侧各有字号
// 框，可单独调字号（默认标题 68 / 附言 22，不调时三行仍等大）。显式改过字号
// 就以填的值为准、不再被自动缩字压回；没动过的行内容过长才自动缩小防超屏
// （见 titleLayout.ts 的 resolveUserFontSize）。
// 2026-12-03：标题与附言只是「片头卡」，只在开场出现。片尾回到全图、全部
// 读数一起回来（finaleAt）时不再重新淡入，中间逐府解说段也保持隐藏。
// 2026-12-06：新增片头「单位」——附言下方蓝色海洋区域里独立的一行文字，
// 文本框留空则不画；有值时与标题 / 附言共用同一条淡出曲线（同一个 header
// 的 opacity + translateY），开场显示、运镜到排名府时消失、片尾不回来。
// 位置 / 字号 / 颜色 / halo 全部来自 `titleLayout.ts` 的 unitOverlay，
// 预览 SVG 与成片同读 topFromBand / right，逐像素同源。
// 排版数值全部来自 `titleLayout.ts`，预览与安全区审计同源。

/** Frames the title takes to fade away once the opening line has been spoken. */
const TITLE_FADE_FRAMES = 9;

/**
 * Re-maps a safe-area rectangle onto the design canvas.
 *
 * The safe area is authored on the canvas in `safe-area.config.json` (1080×1920
 * by default, same as the design canvas), so this is normally an identity map.
 * It only kicks in if someone changes the configured canvas size without
 * touching the layout, in which case the rectangles are scaled instead of
 * silently pointing at the wrong pixels.
 */
const toDesignRect = (
  rect: SafeRect,
  canvas: { width: number; height: number },
): SafeRect => {
  const sx = canvas.width > 0 ? DESIGN_WIDTH / canvas.width : 1;
  const sy = canvas.height > 0 ? DESIGN_HEIGHT / canvas.height : 1;
  if (sx === 1 && sy === 1) return rect;
  return {
    x0: rect.x0 * sx,
    y0: rect.y0 * sy,
    x1: rect.x1 * sx,
    y1: rect.y1 * sy,
  };
};

export const ThailandRankingVideo: React.FC<{ project: ProjectData }> = ({
  project,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const timeline = useMemo(() => buildTimeline(project), [project]);
  // A ranking line is two segments — the rank announcement and the province.
  // The province is lit at the instant its *name* starts being voiced, so while
  // the rank is read out the map still shows the province announced before it.
  const revealedIndex = findRevealedSegmentIndex(timeline.segments, frame);
  const activeSegment =
    revealedIndex === -1 ? undefined : timeline.segments[revealedIndex];
  // Every ranked province and the two beats of its readout: it enters when its
  // name starts being voiced (`revealAt`), leaves when its line ends (`hideAt`),
  // and the whole set comes back together once the narration is over — one
  // silent beat later (`finaleAt`), so the empty map reads as a pause instead of
  // a one-frame blink.
  //
  // The list is deliberately **not** filtered by the current frame: label
  // placement is rank-ordered avoidance, so dropping the not-yet-announced
  // provinces from the input would make an already placed readout jump when a
  // higher rank joins later. The map hides what is not due yet instead of
  // forgetting it.
  const readouts = useMemo(() => {
    const seen = new Set<string>();
    const out: { datum: RankingDatum; revealAt: number; hideAt: number }[] = [];
    for (const segment of timeline.segments) {
      const datum = segment.datum;
      if (!datum) continue;
      const key = String(datum.provinceId).trim().toUpperCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ datum, revealAt: segment.revealAt, hideAt: segment.end });
    }
    return out;
  }, [timeline.segments]);
  // Platform UI safe area. The server resolves it once per job (from the
  // platform config plus the publish-description tier) and writes it into the
  // render props, so the MP4 uses exactly the rectangles the preview showed.
  // Only when it is missing does the render fall back to the built-in defaults.
  const safeArea = useMemo(
    () =>
      project.safeArea ??
      resolveSafeArea(DEFAULT_SAFE_AREA_CONFIG, {
        platform: project.platform,
        description: project.publishDescription ?? "",
      }),
    [project],
  );
  const design = useMemo(() => {
    const canvas = safeArea.canvas;
    const sy = canvas.height > 0 ? DESIGN_HEIGHT / canvas.height : 1;
    const core = toDesignRect(safeArea.coreRect, canvas);
    return {
      core,
      // 四个分区只有一套边界：浮动标签直接用中间核心区（2026-11-07 合并，
      // 不再单独内缩 5px，也不再有「标签安全带 / 内框」这个分区）。
      label: core,
      keepOut: safeArea.interactiveGapRect
        ? toDesignRect(safeArea.interactiveGapRect, canvas)
        : null,
      // 标题不再占用任何一条带（见文件顶部注释），所以这里没有 topMargin：
      // 核心区以上的屏幕像素只有平台安全区本身，渲染端不需要再读它。
      bottomMargin: safeArea.margins.bottom * sy,
      rightMargin: DESIGN_WIDTH - core.x1,
    };
  }, [safeArea]);
  // Static camera: resolved once from the *complete* ranking set, before any
  // frame is rendered. The opening move (below) only *interpolates* between this
  // viewport and the whole-country one — it never re-fits anything per frame, so
  // the framing itself cannot drift while playing.
  // The platform safe area only feeds the fit rectangles — it never introduces
  // per-frame movement, so the camera is just as stable as before.
  const framingStage = useMemo(
    () => ({
      // 2026-11-07 合并：排名府与文字共用中间核心区这一个矩形，页面不再有
      // 「文字边界 / 地图形状边界」两个框。预览端用同一份 safeArea 解析，
      // MP4 与预览构图一致。原先取景矩形靠底图出血参数比核心区大一圈、
      // 把瘦高的地图撑宽；现在收进核心区，地图略窄、两侧留白变多。
      fitRect: design.core,
      mapRect: design.core,
      labelRect: design.label,
      keepOutRect: design.keepOut,
    }),
    [design],
  );
  const framingTarget = useMemo(
    () =>
      resolveViewport(
        geoData as ThailandGeoJson,
        project.rankings.map((ranking) => ranking.provinceId),
        project.framing,
        MAP_STAGE,
        framingStage,
      ),
    [project, framingStage],
  );
  // Where the camera starts: the whole country, resolved through the very same
  // code path (`fitMode: 'full-country'`) instead of inventing a second
  // projection. Overriding only the mode keeps every other option (zoom limits,
  // safe area, presets) identical between the two ends of the move.
  const framingIntro = useMemo(
    () =>
      resolveViewport(
        geoData as ThailandGeoJson,
        project.rankings.map((ranking) => ranking.provinceId),
        { ...(project.framing ?? {}), fitMode: "full-country" as const },
        MAP_STAGE,
        framingStage,
      ),
    [project, framingStage],
  );
  // 「全图溢出值」：只在开场 / 片尾显示整张泰国全图时，于 fitExtent 算出的
  // framingIntro 基础上继续等比放大 / 缩小（正数靠近地图、负数拉远）。
  // 基准 framingIntro 刻意保持未缩放 —— 4 分运镜的 4 个分区视口由
  // zoneViewport(framingIntro, rect, core) 推导，网页预览的 countryPaths /
  // countryLabels / 4 个虚线框也都画在它这套坐标里，不能跟着漂移。
  // 不填参数时 applyCountryOverflow 原样返回同一个对象，成片逐帧不变。
  const framingCountry = useMemo(
    () => applyCountryOverflow(framingIntro, project.framing?.countryOverflow),
    [framingIntro, project.framing?.countryOverflow],
  );
  // Intro camera move. The window comes straight from the timeline — it *is* the
  // opening line — so the camera and the voice start and stop together. Outside
  // the window the camera is pinned to one of the two resolved viewports, which
  // means a video without an opening line is pixel-identical to the old one.
  const cameraProgress =
    timeline.camera.end > timeline.camera.start
      ? interpolate(
          frame,
          [timeline.camera.start, timeline.camera.end],
          [0, 1],
          { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
        )
      : 1;

  /* ---------------------------------------------------------------------- *
   * 4 分运镜（quad）。
   *
   * 两端（开场、片尾）都落在 framingIntro 这张「泰国全图」上，与整体模式
   * 开场的全图完全同源。中间按每个排名府所属的颜色分区切换视口：4 个虚线
   * 框定义在开场全图的 stage 像素坐标系里，把它们放大到核心框并中心对齐，
   * 就是该分区的取景视口（见 quadCamera.zoneViewport 的推导）。
   * ---------------------------------------------------------------------- */
  const quad = useMemo(() => {
    if (project.cameraMode !== "quad") return null;
    const ratio = parseZoneRatio(project.zoneRatio ?? DEFAULT_ZONE_RATIO);
    const geo = geoData as ThailandGeoJson;
    const defaults = defaultZoneRects(framingIntro, geo, ratio);
    const rects = sanitizeZoneRects(
      project.zoneRects,
      ratio,
      defaults,
      MAP_STAGE,
    );
    const viewports: Record<string, ReturnType<typeof zoneViewport>> = {
      // 开场 / 片尾的全图镜头吃溢出调整；4 个分区镜头仍以未缩放的
      // framingIntro 为基准，所以调这个参数不会动中间的分区运镜。
      country: framingCountry,
    };
    QUAD_ZONE_IDS.forEach((zone, index) => {
      viewports[zone] = zoneViewport(framingIntro, rects[index], design.core);
    });
    return {rects, viewports};
  }, [
    project.cameraMode,
    project.zoneRatio,
    project.zoneRects,
    framingIntro,
    framingCountry,
    design.core,
  ]);

  // 逐府解说的镜头序列：同区不生成镜头（只换高亮颜色），跨区才在名次播报
  // 段内插值，府名开口时落位；片尾从最后一个分区拉回全图。
  const quadShots = useMemo(() => {
    if (!quad) return [];
    const provinces: Array<{
      provinceId: string;
      windowStart: number;
      revealAt: number;
    }> = [];
    timeline.segments.forEach((segment, index) => {
      if (segment.part !== "name" || !segment.datum) return;
      const previous = timeline.segments[index - 1];
      provinces.push({
        provinceId: segment.datum.provinceId,
        windowStart:
          previous && previous.part === "rank" ? previous.start : segment.start,
        revealAt: segment.revealAt,
      });
    });
    return buildCameraShots(
      provinces,
      timeline.camera,
      timeline.finalStart,
      timeline.finaleAt,
    );
  }, [quad, timeline]);

  const framing = useMemo(() => {
    // 4 分运镜：按当前帧所在的镜头段，在「全图 / 某分区」之间插值。
    if (quad) {
      const state = cameraStateAtFrame(quadShots, frame);
      const from = quad.viewports[state.from];
      const to = quad.viewports[state.to];
      return state.progress >= 1 ? to : blendViewport(from, to, state.progress);
    }
    // 整体（默认）：开场全图吃溢出调整，运镜从调整后的全图推进到取景结果。
    // 整体模式片尾停在 framingTarget（不回全图），所以只有开场这一段受影响。
    return !framingTarget.cameraMove || cameraProgress >= 1
      ? framingTarget
      : cameraProgress <= 0
        ? framingCountry
        : blendViewport(framingCountry, framingTarget, cameraProgress);
  }, [
    quad,
    quadShots,
    frame,
    framingCountry,
    framingTarget,
    cameraProgress,
  ]);
  const intro = spring({ frame, fps, config: { damping: 18, stiffness: 90 } });
  // 开场：标题卡随开场白淡出（没有开场白时按旧逻辑常驻），中间逐府解说段
  // 不让它盖在地图上。
  const introTitleOpacity =
    timeline.titleEndFrames > 0
      ? interpolate(
          frame,
          [
            timeline.titleEndFrames - 4,
            timeline.titleEndFrames + TITLE_FADE_FRAMES,
          ],
          [1, 0],
          { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
        )
      : 1;
  // 标题只作片头卡：开场淡出后一直隐藏，片尾回到全图（finaleAt）也不再
  // 重新淡入。这里显式在 finaleAt 之后归零，覆盖「没有开场白时开场曲线恒为
  // 1、标题会全程常驻」的边缘情况，保证片尾画面一定没有标题与附言。
  const titleOpacity =
    timeline.finaleAt > 0 && frame >= timeline.finaleAt ? 0 : introTitleOpacity;
  const scale = Math.min(width / DESIGN_WIDTH, height / DESIGN_HEIGHT);

  // 标题三行 + 附言三行的完整版面：行序列、整组统一自适应字号（三行等大）/
  // 颜色 / 字重、条带高度都由共享模块给出；空行不占位，三行全空时
  // bandHeight = 0 不画条带。
  const titleLayout = useMemo(
    () =>
      resolveTitleLayout({
        titleLines: project.titleLines,
        titleSubColor: project.titleSubColor,
        bandOpacity: project.bandOpacity,
        postscript: project.postscript,
        postscriptGap: project.postscriptGap,
        postscriptOffsetX: project.postscriptOffsetX,
        titleFontSizes: project.titleFontSizes,
        postscriptFontSizes: project.postscriptFontSizes,
        // 片头「单位」：与预览 / 时间轴回查同一组输入，规整后成 unitOverlay。
        unitOverlay: project.unitOverlay,
        unitOverlayFontSize: project.unitOverlayFontSize,
        unitOverlayOffsetX: project.unitOverlayOffsetX,
        unitOverlayOffsetY: project.unitOverlayOffsetY,
        // 换行开关：'wrap' 时切多行、仍右对齐；缺省 'nowrap' 保持单行右对齐。
        unitOverlayWrap: project.unitOverlayWrap,
        title: project.title,
        subtitle: project.subtitle,
      }),
    [
      project.titleLines,
      project.titleSubColor,
      project.bandOpacity,
      project.postscript,
      project.postscriptGap,
      project.postscriptOffsetX,
      project.titleFontSizes,
      project.postscriptFontSizes,
      project.unitOverlay,
      project.unitOverlayFontSize,
      project.unitOverlayOffsetX,
      project.unitOverlayOffsetY,
      project.unitOverlayWrap,
      project.title,
      project.subtitle,
    ],
  );
  // 条带 / 附言整组的中心：沿用旧标题「核心框上 1/3」的高度位置。
  // 条带以上下半高居中于该点，附言顺次排在条带下方。
  const titleCenterY =
    design.core.y0 + (design.core.y1 - design.core.y0) / 3;
  // 「单位」的白色细描边 halo：单行与多行（都是右对齐）两种模式共用同一份
  // 样式，值来自共享排版模块（unitOverlay.halo / haloWidth）。
  const unit = titleLayout.unitOverlay;
  const unitTextShadow = unit
    ? [
        `0 0 ${unit.haloWidth}px ${unit.halo}`,
        `0 0 ${unit.haloWidth}px ${unit.halo}`,
        `0 0 ${unit.haloWidth * 2}px ${unit.halo}`,
      ].join(", ")
    : "";

  return (
    <AbsoluteFill
      style={{
        background: theme.background,
        overflow: "hidden",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <div
        style={{
          position: "absolute",
          inset: 0,
          background: `radial-gradient(circle at 50% 42%, ${theme.backgroundGlow} 0%, ${theme.background} 55%)`,
        }}
      />
      <div
        style={{
          position: "relative",
          width: DESIGN_WIDTH,
          height: DESIGN_HEIGHT,
          flexShrink: 0,
          color: theme.text,
          fontFamily: "Arial, Noto Sans Thai, sans-serif",
          transform: `scale(${scale})`,
          transformOrigin: "center center",
        }}
      >
        {/* Bottom layer: the map, full-bleed. It is painted first so the title
            header and the footer float above it instead of shrinking it. */}
        <div
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            width: MAP_STAGE.width,
            height: MAP_STAGE.height,
            overflow: "hidden",
          }}
        >
          <ThailandMap
            geojson={geoData as ThailandGeoJson}
            project={project}
            readouts={readouts}
            active={activeSegment?.datum}
            revealStart={activeSegment?.revealAt ?? 0}
            allAt={timeline.finaleAt}
            framing={framing}
          />
        </div>
        {/* 标题三行 + 可调透明度的白条带 + 条带下方的附言三行。
            整组中心沿用旧标题的「核心框上 1/3」位置；只在开场显示，随开场白
            淡出，片尾回到全图时不重新出现（titleOpacity 在 finaleAt 后归零）。
            行序列 / 逐行可配置字号 / 颜色 / 条带高度全部来自 `titleLayout`，
            所以网页预览、安全区审计与 MP4 看到的是同一份版面。 */}
        {/* 只有「单位」有值、标题三行与附言全空时也要渲染 header，
            否则那一行文字会跟着整个 header 一起消失。 */}
        {titleLayout.totalHeight > 0 || titleLayout.unitOverlay ? (
          <header
            style={{
              position: "absolute",
              left: 0,
              width: DESIGN_WIDTH,
              // 条带中心对齐旧标题中心；附言顺次排在条带下方。
              top: titleCenterY - titleLayout.bandHeight / 2,
              opacity: intro * titleOpacity,
              transform: `translateY(${(1 - intro) * 18 - (1 - titleOpacity) * 16}px)`,
            }}
          >
            {/* 白色条带：宽 = 整个视频屏幕宽，高 = 三行实际内容高 + 上下内边距。
                三行全空时 bandHeight = 0，这里整块不渲染。 */}
            {titleLayout.bandHeight > 0 ? (
              <div
                style={{
                  width: "100%",
                  height: titleLayout.bandHeight,
                  // 条带透明度由网页「条带透明度」框决定，与预览 / 审计同源；
                  // 缺省 0.4 时与旧的 TITLE_COLORS.band 是同一个字符串。
                  background: titleLayout.bandColor,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  overflow: "hidden",
                }}
              >
                {titleLayout.lines.map((line) => (
                  <div
                    key={line.key}
                    style={{
                      boxSizing: "border-box",
                      width: `calc(100% - ${TITLE_SIDE_PADDING * 2}px)`,
                      height: line.lineHeight,
                      lineHeight: `${line.lineHeight}px`,
                      fontSize: line.fontSize,
                      fontFamily: line.fontFamily,
                      fontWeight: line.fontWeight,
                      color: line.color,
                      textAlign: "center",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                    }}
                  >
                    {line.text}
                  </div>
                ))}
              </div>
            ) : null}
            {/* 附言：条带下方、右对齐、不在白色条带上；三行都可空，空行不占位。
                与标题的距离由网页「与标题间隔距离」框决定（titleLayout.postscriptGap），
                整体左右平移由「附言整体平移」框决定（titleLayout.postscriptOffsetX）。
                深蓝字配白色细描边，压在蓝海 / 白陆地上都可读。 */}
            {titleLayout.postscript.length > 0 ? (
              <div
                style={{
                  boxSizing: "border-box",
                  width: "100%",
                  paddingTop: titleLayout.postscriptGap,
                  paddingRight: POSTSCRIPT_SIDE_PADDING,
                  textAlign: "right",
                  // 整体水平平移：正数右移 / 负数左移，与预览 SVG 的 psRight 同源。
                  transform: `translateX(${titleLayout.postscriptOffsetX}px)`,
                }}
              >
                {titleLayout.postscript.map((line, index) => (
                  <div
                    key={index}
                    style={{
                      height: line.lineHeight,
                      lineHeight: `${line.lineHeight}px`,
                      fontSize: line.fontSize,
                      fontFamily: line.fontFamily,
                      fontWeight: 700,
                      color: line.color,
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      // 白色光晕当 halo：深蓝字压在蓝海 / 白陆地上都读得清，
                      // 且不像 -webkit-text-stroke 那样盖住字形。
                      textShadow: [
                        `0 0 ${POSTSCRIPT_HALO_WIDTH}px ${TITLE_COLORS.postscriptHalo}`,
                        `0 0 ${POSTSCRIPT_HALO_WIDTH}px ${TITLE_COLORS.postscriptHalo}`,
                        `0 0 ${POSTSCRIPT_HALO_WIDTH * 2}px ${TITLE_COLORS.postscriptHalo}`,
                      ].join(", "),
                    }}
                  >
                    {line.text}
                  </div>
                ))}
              </div>
            ) : null}
            {/* 片头「单位」：附言最后一行下方（默认 250px）的蓝色海洋区域，
                深蓝字配白色细描边 halo，样式与附言一致。绝对定位在 header 内、
                不占文档流；top 用共享模块的 topFromBand（header 的 top 就是
                条带顶）。显示时机完全跟随 header 的 opacity / translateY，
                所以开场出现、运镜到排名府时淡出、片尾不回来。
                下拉「不换行」：单行右对齐，用 offsetX 的 translateX，与预览
                SVG 的 right 锚点同源 —— 这一分支与上一轮逐帧一致。
                下拉「换行」：按共享模块切好的 lines 逐行画、**同样右对齐**，
                容器与不换行分支同构（left:0 / width:100% / paddingRight /
                textAlign:right / translateX(offsetX)），每行右端都贴 right，
                与预览 SVG 的 text-anchor="end" x=anchorX 同源。留空则不渲染。 */}
            {unit ? (
              unit.wrap === "wrap" ? (
                <div
                  style={{
                    position: "absolute",
                    left: 0,
                    top: unit.topFromBand,
                    boxSizing: "border-box",
                    width: "100%",
                    paddingRight: POSTSCRIPT_SIDE_PADDING,
                    textAlign: "right",
                    transform: `translateX(${unit.offsetX}px)`,
                    height: unit.blockHeight,
                    overflow: "hidden",
                  }}
                >
                  {unit.lines.map((line, index) => (
                    <div
                      key={index}
                      style={{
                        height: unit.lineHeight,
                        lineHeight: `${unit.lineHeight}px`,
                        fontSize: unit.fontSize,
                        fontFamily: unit.fontFamily,
                        fontWeight: 700,
                        color: unit.color,
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textShadow: unitTextShadow,
                      }}
                    >
                      {line}
                    </div>
                  ))}
                </div>
              ) : (
                <div
                  style={{
                    position: "absolute",
                    left: 0,
                    top: unit.topFromBand,
                    boxSizing: "border-box",
                    width: "100%",
                    paddingRight: POSTSCRIPT_SIDE_PADDING,
                    textAlign: "right",
                    transform: `translateX(${unit.offsetX}px)`,
                    height: unit.lineHeight,
                    lineHeight: `${unit.lineHeight}px`,
                    fontSize: unit.fontSize,
                    fontFamily: unit.fontFamily,
                    fontWeight: 700,
                    color: unit.color,
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textShadow: unitTextShadow,
                  }}
                >
                  {unit.text}
                </div>
              )
            ) : null}
          </header>
        ) : null}
        <footer
          style={{
            position: "absolute",
            bottom: design.bottomMargin + 24,
            left: design.core.x0,
            right: design.rightMargin,
            display: "flex",
            justifyContent: "space-between",
            fontSize: 18,
            letterSpacing: 3,
            color: theme.mutedText,
          }}
        >
          {/* <span>PROVINCE DATA VISUALIZATION</span> */}
          {/* <span>
            {String(project.rankings.length).padStart(2, "0")} PROVINCES
          </span> */}
        </footer>
        {/* Development-only overlay: rendered only when the props explicitly ask
            for it, and the production render props never do. */}
        {isDebugOverlayEnabled(project) ? (
          <SafeAreaOverlay resolution={safeArea} />
        ) : null}
      </div>
      {project.audioSrc ? <Audio src={staticFile(project.audioSrc)} /> : null}
    </AbsoluteFill>
  );
};
