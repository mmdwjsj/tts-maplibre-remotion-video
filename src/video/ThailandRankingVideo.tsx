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
import { ThailandMap } from "./components/ThailandMap";
import { SafeAreaOverlay } from "./components/SafeAreaOverlay";
import { MAP_STAGE, blendViewport, resolveViewport } from "../framing/resolveViewport";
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
// The title deliberately owns **no band of its own**: it is an intro card that
// fades out with the opening line, so reserving a strip at the top of the framing
// rect wastes a fifth of the picture for two seconds. It sits directly on the map
// with its centre one third of the way down the framing rect, and stays legible
// on its own — dark ink on bright water or white land. No scrim either: a
// gradient band would read as a separate zone, which is exactly what this layout
// avoids. The footer carries no text, so it has none for the same reason.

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
      country: framingIntro,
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
    // 整体（默认）：与本次改动前完全一致。
    return !framingTarget.cameraMove || cameraProgress >= 1
      ? framingTarget
      : cameraProgress <= 0
        ? framingIntro
        : blendViewport(framingIntro, framingTarget, cameraProgress);
  }, [quad, quadShots, frame, framingIntro, framingTarget, cameraProgress]);
  const intro = spring({ frame, fps, config: { damping: 18, stiffness: 90 } });
  // The title is only an intro card: it leaves the stage as soon as the opening
  // line has been spoken, so it never competes with the map for attention.
  const titleOpacity =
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
  const scale = Math.min(width / DESIGN_WIDTH, height / DESIGN_HEIGHT);

  // 标题字体自适应变小
  const getTitleFontSize = (title: string) => {
    const visualLength = Array.from(title.trim()).reduce((length, char) => {
      return length + (/[\u0000-\u00ff]/.test(char) ? 0.55 : 1);
    }, 0);

    if (visualLength <= 20) return 46;
    if (visualLength <= 30) return 42;
    if (visualLength <= 42) return 38;
    return 34;
  };

  const titleFontSize = getTitleFontSize(project.title);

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
        {/* The headline is an overlay, not a zone: its centre sits one third of
            the way down the framing rect, it spans that rect's full width, and it
            simply fades out with the opening line. Nothing is reserved for it —
            no top band, no scrim — so the map keeps the whole framing rect
            before, during and after the title. */}
        <header
          style={{
            position: "absolute",
            top: design.core.y0 + (design.core.y1 - design.core.y0) / 3,
            left: design.core.x0 + 32,
            right: DESIGN_WIDTH - design.core.x1 + 32,
            textAlign: "center",
            opacity: intro * titleOpacity,
            transform: `translateY(calc(-50% + ${(1 - intro) * 18 - (1 - titleOpacity) * 16}px))`,
          }}
        >
          {/* <div style={{ fontSize: 22, letterSpacing: 7, color: theme.accent }}>
            DATA / THAILAND
          </div> */}
          <h1
            style={{
              fontSize: titleFontSize,
              lineHeight: 1.15,
              margin: "0 0 8px",
              letterSpacing: 1,
              overflowWrap: "anywhere",
              textAlign: "center",

              // 最多显示两行
              display: "-webkit-box",
              WebkitBoxOrient: "vertical",
              WebkitLineClamp: 2,
              overflow: "hidden",
            }}
          >
            {project.title}
          </h1>
          <div style={{ fontSize: 28, color: theme.mutedText }}>
            {project.subtitle}
          </div>
        </header>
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
