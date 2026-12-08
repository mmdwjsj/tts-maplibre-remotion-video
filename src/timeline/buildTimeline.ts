// The `.ts` extension is deliberate: it keeps this module loadable straight
// from Node (type stripping) so `scripts/timeline/timeline.test.mjs` can test
// the real implementation instead of a copy.
import { animation } from "../config/theme.ts";
import type { AudioSegment, ProjectData, RankingDatum } from "../types";

/**
 * Which piece of a narrated line a segment covers.
 *
 * A ranking line is spoken in two pieces — the rank announcement
 * (`อันดับ 3`) and then the province itself — and the map lights the province
 * when the *second* piece starts. `line` is a whole line in one piece: it is
 * what render props written before the split carry, and what a line that says
 * nothing about ranks would fall back to.
 */
export type TimelinePart =
  | "opening"
  | "rank"
  | "name"
  | "line"
  | "closing";

/**
 * A continuous block of the video timeline.
 *
 * The narration occupies `[start, start + duration)` and `revealAt` is the
 * instant the map reacts to it. Revealing a province when its *name* is voiced
 * (rather than when its line begins, or when the whole line has been read out)
 * is what keeps the highlight on the voice: the rank is announced first, the
 * province lights up as it is being named.
 */
export type TimelineSegment = {
  key: string;
  /**
   * The province this segment belongs to; absent on `opening`, `rank` and
   * `closing` (neither has a province to light).
   */
  datum?: RankingDatum;
  part: TimelinePart;
  /** Frame the narration for this piece starts. */
  start: number;
  /** Spoken length in frames; the narration occupies `[start, start + duration)`. */
  duration: number;
  /**
   * Frame the province lights up.
   *
   * - `name`: `start` — the province appears as its name is voiced.
   * - `rank` / `opening`: the end of the narration (nothing to light).
   * - `line`: the end of the narration, because the name is inside it.
   */
  revealAt: number;
  /** Frame the segment ends, trailing silence included. */
  end: number;
};

/**
 * The intro camera move, in frames.
 *
 * The video opens on the whole country (title card). The camera then flies into
 * the resolved framing between two fixed beats:
 *
 *  - `start`: `CAMERA_START_DELAY_SECONDS` after the video begins, so the first
 *    frame or two hold still on the whole country instead of already moving;
 *  - `end`: the instant the *first* ranking line finishes announcing its rank
 *    ("อันดับ 5" / "第五名"). The province name that follows is still spoken with
 *    the camera standing still, so the first highlight never lands mid-move.
 *
 * `start === end` means "no move": there is nothing to land on (no ranking line
 * and no opening line), so the camera simply sits on the target framing from
 * frame 0, exactly like before this feature existed.
 */
export type CameraMove = {
  start: number;
  end: number;
};

/**
 * Seconds after the video begins before the camera starts moving.
 * 运镜开始时间
 * This is the knob for the *start* of the move: `0` starts on frame 0, `0.5`
 * holds the whole-country shot for half a second first.
 */
export const CAMERA_START_DELAY_SECONDS = 1;

/**
 * Hard override for the *end* of the move, in seconds from the video start.
 * 运镜结束时间
 * `null` (default) means "automatic": land when the first ranking line has
 * finished announcing its rank (`อันดับ 5` / `第五名`). Set a number to pin the
 * landing beat to an absolute time instead — it is clamped to at least one frame
 * after the start, so a too-early value degrades into a very short move rather
 * than a negative one.
 */
export const CAMERA_END_SECONDS: number | null = null;

/**
 * Shortest move, in frames. If the first rank announcement is spoken faster
 * than the start delay, the opening still needs a beat to travel: the start is
 * pulled back instead of collapsing into a one-frame cut.
 */
const CAMERA_MIN_FRAMES = 6;

/**
 * 片尾「全部读数一起展示」的停留秒数。
 *
 * 读数改成逐府出现、说完就消失之后，完整的排名榜单要到**最后一句解说念完**
 * 才凑齐（`timeline.finaleAt`）。沿用以前"句间停顿"那点时间（约 1.5s）会
 * 让整份榜单几乎一闪而过，所以这里按府数给足读数时间，并封顶避免尾巴拖太长：
 * 5 个府 ≈ 4.5s，10 个府 ≈ 6.5s，最多 8s。这段时间**不含**终场入场前的静默
 * 间隔（{@link FINALE_PAUSE_SECONDS}），两者相加才是片尾总长度。
 */
export const finaleHoldSeconds = (provinceCount: number): number => {
  const count =
    Number.isFinite(provinceCount) && provinceCount > 0
      ? Math.round(provinceCount)
      : 1;
  return Math.min(8, +(2.5 + 0.4 * count).toFixed(2));
};

/**
 * 片尾「空一拍」的秒数。
 *
 * 最后一句解说念完，最后一个读数正好淡出（`hideAt === finalStart`），此前
 * 终场动画就在**同一帧**起跳——观感是「啪一下没了、又啪一下全回来」。这里
 * 留一段没有文字的静默间隔：地图安静一下，完整榜单再一起回来，落差才有呼吸。
 * 0.6s ≈ 18 帧（30fps）。
 */
export const FINALE_PAUSE_SECONDS = 0.6;

/**
 * 结束语念完之后的收尾停留（秒）。
 *
 * 结束语是整支视频最后一句，说完立刻切黑会显得被掐断。这里留一点余韵，让
 * 完整榜单在声音停下后再停 1.5s。这段只影响**有结束语**的视频；没有结束语
 * 时视频长度、节奏与以前逐帧一致。
 */
export const CLOSING_HOLD_SECONDS = 1.5;

/**
 * 结束语相对「最后一句排名念完」的固定延迟：空一拍 + 片尾全部展示。
 *
 * 这段静默不是普通的句间停顿，而是**已经把完整榜单亮出来给人看**的时间，
 * 所以结束语要在它之后才开口。服务端把这段静默写进前一段的 `gapAfter`，
 * 时间轴只负责按音频还原，两边用的是同一个函数。
 */
export const closingDelaySeconds = (finaleHold: number): number =>
  FINALE_PAUSE_SECONDS + Math.max(0, finaleHold);

/**
 * 片尾「全部读数一起展示」实际停留多少秒。
 *
 * 有结束语时这段停留**就是**结束语前的那段静音（见
 * {@link closingDelaySeconds}）：网页「片尾全部展示」要能独立把它调大调小，
 * 所以直接采用用户值，不再被各排名解说间隔 `gap` 兜底。否则 `gap = 2` 时
 * 把滑块从 2 调到 0 完全没反应，用户以为参数坏了。`gap` 只管解说节奏，
 * 不该反过来锁死片尾。
 *
 * 没有结束语时片尾是视频最后一幕，太短会让刚亮起的 #1 读数一闪而过，
 * 所以保留 `max(gap, finaleHold)` 的兜底——这条分支与旧版逐帧一致。
 */
export const resolveFinalHoldSeconds = (
  finaleHold: number,
  gap: number,
  hasClosing: boolean,
): number => {
  const hold = Number.isFinite(finaleHold) ? Math.max(0, finaleHold) : 0;
  const lineGap = Number.isFinite(gap) ? Math.max(0, gap) : 0;
  return hasClosing ? hold : Math.max(lineGap, hold);
};

export type VideoTimeline = {
  introFrames: number;
  /**
   * Frame at which the title header must be gone, `0` when it should stay.
   *
   * The header only introduces the video, so it fades out the moment the opening
   * line has been spoken — after that it would just sit on top of the map. With
   * no opening line there is nothing to finish, so the header stays.
   */
  titleEndFrames: number;
  /** Intro camera move: whole country → resolved framing, across the opening line. */
  camera: CameraMove;
  segments: TimelineSegment[];
  /**
   * Frame the last **ranking** line ends — the final readout has finished fading
   * here. A closing line, when present, is spoken after the finale and therefore
   * sits *after* `finaleAt`, not before it.
   */
  finalStart: number;
  /**
   * Frame the complete ranking comes back: `finalStart` plus the silent beat
   * ({@link FINALE_PAUSE_SECONDS}), so leaving and returning never touch.
   */
  finaleAt: number;
  totalFrames: number;
};

/**
 * Share of a line taken by the rank announcement (`อันดับ 3 `). The audio path
 * measures the real split from the real text; the offline path has no text, so
 * it uses the share the Thai template produces (9 of 45 characters for a typical
 * line).
 */
export const RANK_PREFIX_SHARE = 0.2;

const timelineCache = new WeakMap<ProjectData, VideoTimeline>();

const toFrames = (seconds: number, fps: number) =>
  Math.round(Math.max(0, seconds) * fps);

/**
 * Resolves the intro camera window from the segments themselves.
 *
 * The landing beat is the end of the first `rank` piece — a rank piece has
 * nothing to light up, so its `revealAt` *is* the instant its words stop being
 * spoken (`อันดับ 5`), and it excludes the silence that follows. No `rank`
 * piece (a video with no ranking lines) falls back to the opening line's end, so
 * the move still has somewhere sensible to land.
 *
 * The start is `CAMERA_START_DELAY_SECONDS`, except when that would leave less
 * than `CAMERA_MIN_FRAMES` of travel: then it is pulled back towards frame 0 so
 * the shot still glides in instead of snapping.
 */
const resolveCameraMove = (
  segments: TimelineSegment[],
  fps: number,
): CameraMove => {
  const firstRank = segments.find((segment) => segment.part === "rank");
  const automatic = firstRank ? firstRank.revealAt : (segments[0]?.revealAt ?? 0);
  const override =
    CAMERA_END_SECONDS === null || !Number.isFinite(CAMERA_END_SECONDS)
      ? null
      : toFrames(CAMERA_END_SECONDS, fps);
  // An override still has to land after the start; a value that would invert the
  // window is pushed one frame past it instead of being silently ignored.
  const delay = toFrames(CAMERA_START_DELAY_SECONDS, fps);
  const landAt = override === null ? automatic : Math.max(override, delay + 1);
  if (landAt <= 0) return {start: 0, end: 0};

  return {
    start: Math.min(delay, Math.max(0, landAt - CAMERA_MIN_FRAMES)),
    end: landAt,
  };
};

/** The spoken countdown reveals the lowest rank first and #1 last. */
const sortByRevealOrder = (rankings: RankingDatum[]) =>
  [...rankings].sort((a, b) => b.rank - a.rank);

const partOf = (segment: AudioSegment): TimelinePart => {
  if (segment.type === "opening") return "opening";
  if (segment.type === "closing") return "closing";
  if (segment.part === "rank") return "rank";
  if (segment.part === "name") return "name";
  return "line";
};

/**
 * Follows the synthesized audio exactly: each segment's start, duration and
 * trailing silence come from the real audio, so the map highlight stays in sync
 * with the narration. Boundaries are rounded from absolute seconds (never
 * accumulated from rounded deltas) to avoid frame drift over long videos.
 */
const buildFromAudioSegments = (
  project: ProjectData,
  fps: number,
): VideoTimeline => {
  const byRank = new Map(
    sortByRevealOrder(project.rankings).map((datum) => [datum.rank, datum]),
  );
  const segments: TimelineSegment[] = [];
  let previousSeconds = 0;
  let previousFrame = 0;
  // The instant the last *ranking* line stops being spoken. With a closing line
  // that is when the readouts fade out — the sign-off comes later, after the
  // whole ranking has been on screen, and must not move this beat.
  let lastRankingEndFrame = 0;
  let hasClosing = false;

  (project.audioSegments ?? []).forEach((segment, index) => {
    const spokenSeconds = Math.max(0, segment.duration);
    const gapSeconds = Math.max(0, segment.gapAfter ?? 0);
    const part = partOf(segment);
    if (part === "closing") hasClosing = true;
    const start = previousFrame;
    const narrated = Math.max(
      start + 1,
      toFrames(previousSeconds + spokenSeconds, fps),
    );
    const end = Math.max(
      narrated,
      toFrames(previousSeconds + spokenSeconds + gapSeconds, fps),
    );
    const datum =
      part === "rank" || part === "opening" || segment.rank === undefined
        ? undefined
        : byRank.get(segment.rank);

    segments.push({
      key: `${segment.type}-${segment.rank ?? "intro"}-${part}-${index}`,
      datum,
      part,
      start,
      duration: narrated - start,
      // A province lights the moment its name starts being voiced: the rank has
      // just been read out and the voice is moving onto the province itself.
      revealAt: part === "name" ? start : narrated,
      end,
    });

    if (part !== "closing") lastRankingEndFrame = narrated;

    previousSeconds += spokenSeconds + gapSeconds;
    previousFrame = end;
  });

  // Without a sign-off this is exactly the end of the audio, as before. With one,
  // it must stay on the last ranking line: the readouts leave there, and the
  // complete ranking comes back one pause later — *before* the closing words.
  const finalStart = hasClosing
    ? lastRankingEndFrame
    : toFrames(previousSeconds, fps);
  // The complete ranking waits one silent beat after the last line, so the
  // closing shot is preceded by an empty map instead of a one-frame blink.
  const finalePause = toFrames(FINALE_PAUSE_SECONDS, fps);
  const opening =
    segments[0] && segments[0].part === "opening" ? segments[0] : undefined;

  return {
    introFrames: 0,
    titleEndFrames: opening ? opening.revealAt : 0,
    // Starts CAMERA_START_DELAY_SECONDS in, lands when the first rank has been
    // announced — the province is then named in front of a standing camera.
    camera: resolveCameraMove(segments, fps),
    segments,
    finalStart,
    finaleAt: finalStart + finalePause,
    // Without a sign-off: round up so the rendered video is never shorter than
    // the audio track. The pause is *added* to the hold, so the empty beat never
    // eats reading time.
    //
    // With one: the finale pause and the whole-ranking hold are already inside
    // the audio (they are the silence before the closing line), so the video is
    // simply the audio plus the short tail after the last spoken word.
    totalFrames: hasClosing
      ? previousFrame + toFrames(CLOSING_HOLD_SECONDS, fps)
      : Math.max(
          previousFrame + finalePause,
          Math.ceil(
            (previousSeconds +
              FINALE_PAUSE_SECONDS +
              (project.finalHoldDuration ?? 0)) *
              fps,
          ),
        ),
  };
};

/**
 * Offline fallback used by Remotion Studio / CLI when no audio segment metadata
 * is available: every province gets its nominal `narrationDuration`, split into
 * the same rank-then-name pair so the studio preview keeps the same rhythm.
 */
const buildFromNarrationDurations = (
  project: ProjectData,
  fps: number,
): VideoTimeline => {
  const introFrames = toFrames(project.introDuration ?? animation.introDuration, fps);
  const segments: TimelineSegment[] = [];
  let previousSeconds = 0;
  let previousFrame = introFrames;

  sortByRevealOrder(project.rankings).forEach((datum) => {
    const lineSeconds =
      datum.narrationDuration ?? animation.defaultSegmentDuration;
    const rankSeconds = lineSeconds * RANK_PREFIX_SHARE;
    const nameSeconds = lineSeconds - rankSeconds;
    const pieces: Array<{part: TimelinePart; seconds: number; datum?: RankingDatum}> = [
      {part: "rank", seconds: rankSeconds},
      {part: "name", seconds: nameSeconds, datum},
    ];

    pieces.forEach((piece) => {
      const start = previousFrame;
      const narrated = Math.max(
        start + 1,
        introFrames + toFrames(previousSeconds + piece.seconds, fps),
      );

      segments.push({
        key: `rank-${datum.rank}-${piece.part}`,
        datum: piece.datum,
        part: piece.part,
        start,
        duration: narrated - start,
        revealAt: piece.part === "name" ? start : narrated,
        end: narrated,
      });

      previousSeconds += piece.seconds;
      previousFrame = narrated;
    });
  });

  const holdSeconds = project.finalHoldDuration ?? animation.finalHoldDuration;
  const finalePause = toFrames(FINALE_PAUSE_SECONDS, fps);

  return {
    introFrames,
    // The silent intro card is the only thing before the first reveal here, so
    // the header lives exactly as long as it does.
    titleEndFrames: introFrames,
    // No audio to follow: the same two beats still apply, measured inside the
    // silent intro card, so the Remotion Studio preview shows the MP4's fly-in.
    camera: resolveCameraMove(segments, fps),
    segments,
    finalStart: previousFrame,
    finaleAt: previousFrame + finalePause,
    totalFrames: Math.max(
      previousFrame + finalePause,
      introFrames + Math.ceil((previousSeconds + FINALE_PAUSE_SECONDS + holdSeconds) * fps),
    ),
  };
};

export const buildTimeline = (project: ProjectData): VideoTimeline => {
  const cached = timelineCache.get(project);
  if (cached) return cached;

  const fps = project.fps ?? animation.fps;
  const timeline = project.audioSegments?.length
    ? buildFromAudioSegments(project, fps)
    : buildFromNarrationDurations(project, fps);

  timelineCache.set(project, timeline);
  return timeline;
};

/**
 * Index of the segment the map currently reacts to: the last one whose
 * `revealAt` has been reached. `-1` means nothing is lit yet, either because the
 * video has not started or because only the opening line has played.
 *
 * A `rank` piece shares its `revealAt` with the `name` piece that follows it, so
 * during the announcement the index still points at the *previous* province —
 * and the moment the name starts it slides onto the new one.
 */
export const findRevealedSegmentIndex = (
  segments: TimelineSegment[],
  frame: number,
): number => {
  let revealed = -1;
  for (let index = 0; index < segments.length; index += 1) {
    if (segments[index].revealAt > frame) break;
    revealed = index;
  }
  return revealed;
};
