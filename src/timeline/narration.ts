// The `.ts` extension is deliberate: it keeps this module loadable straight from
// Node (type stripping) so the web server and `scripts/timeline/*.test.mjs`
// share exactly one implementation — the same rule `provinceAudit.ts` and
// `buildTimeline.ts` follow. `labelPlacement.ts` is likewise zero-dependency,
// so the imported value formatter stays loadable without a bundler.

import {formatRankingValue} from '../video/layout/labelPlacement.ts';

/**
 * Turning the ranking table into the narration the engine actually speaks, and
 * locating the boundaries *inside* that narration.
 *
 * This is what the timeline is split on: the boundary between the rank
 * announcement and the province name is measured in the real spoken line (the
 * text the synthesizer is handed), not estimated from a share of the line. The
 * highlight therefore lands exactly where the voice reaches the province name.
 */

export type NarrationPart = { part: "rank" | "name"; text: string };

export type NarrationRanking = {
  rank: number;
  provinceEn?: string;
  provinceTh?: string;
  value?: number;
};

/** `provinceTh` is what the Thai voice reads; `provinceEn` is the fallback. */
const provinceName = (ranking: NarrationRanking) =>
  String(ranking.provinceTh || ranking.provinceEn || "").trim();

/**
 * The line the server writes when the script gives us nothing usable.
 *
 * 2026-12-03：只写泰文府名，不再附括号英文名 —— 泰语 TTS 会把
 * "(Chiang Mai)" 也念出来，而它与泰文名 เชียงใหม่ 几乎同音，听起来像府名
 * 被播报了两遍。网页 `narration()` 与服务端 fallback 保持同一格式，三处同源。
 * 去掉英文名不影响 splitSpokenLine：切点仍落在泰文府名上。
 *
 * 2026-12-06：数值改走共享的 `formatRankingValue`（最多 7 位小数），与画面
 * 读数、网页解说词一致 —— 旧的 `toLocaleString()` 默认只留 3 位。
 */
export const buildRankingLine = (ranking: NarrationRanking): string =>
  `Rank ${ranking.rank}: ${ranking.provinceTh || ranking.provinceEn}, ${formatRankingValue(ranking.value)}`;

/**
 * Splits one spoken line into the rank announcement and the province itself.
 *
 * The cut is placed on the province name inside `line`. When the line does not
 * contain the name at all (a hand-written line), it falls back to cutting right
 * after the rank number, so the two pieces still tile the line exactly — which
 * is what keeps the character-proportional timing honest. Returns `null` only
 * when the line cannot be split sensibly; the caller then keeps it whole.
 */
export const splitSpokenLine = (
  line: unknown,
  ranking: NarrationRanking,
): NarrationPart[] | null => {
  const text = String(line ?? "");
  if (!text.trim()) return null;

  const name = provinceName(ranking);
  const nameAt = name ? text.indexOf(name) : -1;
  if (nameAt > 0) {
    return [
      { part: "rank", text: text.slice(0, nameAt) },
      { part: "name", text: text.slice(nameAt) },
    ];
  }

  // No province name to cut on: cut after the rank number instead ("อันดับ 3 " /
  // "Rank 3: "), keeping any whitespace with the announcement.
  const rankMatch = /\d+/.exec(text);
  if (!rankMatch) return null;
  const afterRank = rankMatch.index + rankMatch[0].length;
  const padding = /^\s*/.exec(text.slice(afterRank))?.[0].length ?? 0;
  const cut = afterRank + padding;

  return cut > 0 && cut < text.length
    ? [
        { part: "rank", text: text.slice(0, cut) },
        { part: "name", text: text.slice(cut) },
      ]
    : null;
};

/**
 * Splits the narration textarea into the lines the engine will speak. The UI
 * joins them with a blank line, so that is the separator.
 */
export const splitScriptLines = (script: unknown): string[] =>
  String(script ?? "")
    .split(/\r?\n\s*\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

/**
 * The script is the ground truth for the timeline — but only while it still
 * lines up with the ranking table. A hand-edited script with a different number
 * of blocks would desync every single highlight, so it is ignored (and the
 * generated lines are used instead) unless the count matches exactly.
 */
export const alignScriptLines = (
  script: unknown,
  expected: number,
): string[] | null => {
  const lines = splitScriptLines(script);
  return lines.length === expected ? lines : null;
};

/**
 * Reorders the spoken ranking lines into the video's reveal order
 * (last place → #1), before the TTS engine sees the script.
 *
 * The table is written in ascending rank order, so hand-written or pasted
 * scripts are usually "อันดับ 1 … อันดับ 10 …". The video, however, reveals
 * in descending order and the server pairs lines with items **by position**.
 * An ascending script therefore mirrors the whole video: the voice says
 * "อันดับ 1 Bangkok" while the map lights the #10 province.
 *
 * Each middle line is identified by the province name inside it (Thai first,
 * then English, longest match wins), falling back to its first number
 * ("อันดับ 5" / "Rank 5:"). Lines that cannot be matched unambiguously are
 * left untouched — `null` means "do not reorder", never "guess".
 */
export const reorderScriptLines = (
  script: unknown,
  rankings: NarrationRanking[],
  opening: string,
  closing: string,
): {text: string; reordered: boolean} | null => {
  const lines = splitScriptLines(script);
  const head = opening ? 1 : 0;
  const tail = closing ? 1 : 0;
  if (lines.length !== head + rankings.length + tail) return null;

  const middle = lines.slice(head, lines.length - tail);
  const pairs = middle.map((line) => {
    const byName = rankings
      .filter((ranking) => {
        const th = String(ranking.provinceTh ?? "").trim();
        const en = String(ranking.provinceEn ?? "").trim();
        return (th.length > 1 && line.includes(th)) || (en.length > 1 && line.includes(en));
      })
      .sort(
        (a, b) =>
          String(b.provinceTh ?? b.provinceEn ?? "").length -
          String(a.provinceTh ?? a.provinceEn ?? "").length,
      )[0];
    if (byName) return {line, rank: Number(byName.rank)};

    const number = /\d+/.exec(line);
    if (!number) return null;
    const byRank = rankings.find(
      (ranking) => String(ranking.rank) === number[0],
    );
    return byRank ? {line, rank: Number(byRank.rank)} : null;
  });
  if (pairs.some((pair) => pair === null)) return null;
  const ranks = pairs.map((pair) => pair!.rank);
  if (new Set(ranks).size !== rankings.length) return null;

  const byRank = new Map(pairs.map((pair) => [pair!.rank, pair!.line]));
  const revealOrder = [...rankings].sort(
    (a, b) => Number(b.rank) - Number(a.rank),
  );
  const ordered = revealOrder.map((ranking) => byRank.get(Number(ranking.rank))!);
  const reordered = ordered.some((line, index) => line !== middle[index]);
  const text = [
    ...lines.slice(0, head),
    ...ordered,
    ...(tail ? lines.slice(lines.length - tail) : []),
  ].join("\n\n");
  return {text, reordered};
};

/**
 * Builds one ranking item: the line as it will be spoken, plus the two pieces it
 * is spoken in. `spokenLine` is the real line from the script (see
 * `alignScriptLines`); when it is missing or cannot be split, the generated line
 * and its split are used instead, so the timeline always gets two non-empty
 * pieces.
 */
export const buildRankingNarration = (
  ranking: NarrationRanking,
  spokenLine?: string,
): { text: string; parts: NarrationPart[] } => {
  const fallback = buildRankingLine(ranking);
  const generated: NarrationPart[] = [
    { part: "rank", text: `Rank ${ranking.rank}: ` },
    { part: "name", text: fallback.slice(`Rank ${ranking.rank}: `.length) },
  ];
  const line = String(spokenLine ?? "").trim();
  const parts = line ? splitSpokenLine(line, ranking) : null;

  return parts && parts.every((part) => part.text.length > 0)
    ? { text: line, parts }
    : { text: fallback, parts: generated };
};
