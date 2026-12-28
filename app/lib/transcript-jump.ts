import type { Segment } from "./db";

const TIMESTAMP = String.raw`\[(?:\d{1,2}:)?\d{1,3}:\d{2}\]`;

/** Split text so that every `[mm:ss]` or `[hh:mm:ss]` mark is its own part. */
export function splitTimestamps(text: string): string[] {
  return text.split(new RegExp(`(${TIMESTAMP})`, "g"));
}

export function replaceTimestamps(text: string, render: (mark: string, seconds: number) => string): string {
  return text.replace(new RegExp(TIMESTAMP, "g"), (mark) => render(mark, parseTimestamp(mark) ?? 0));
}

/** Seconds for a whole `[mm:ss]` or `[hh:mm:ss]` mark, or null for any other text. */
export function parseTimestamp(text: string): number | null {
  if (!new RegExp(`^${TIMESTAMP}$`).test(text)) return null;
  return text.slice(1, -1).split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

/**
 * The segment and word that a timestamp points at. Timestamps are cut to whole seconds, so
 * [33:31] means the segment starting at 33:31.6, not the one before it that ends at 33:31.2.
 */
export function findTranscriptTarget(segments: Segment[], time: number): { segment: Segment; wordIndex: number } | null {
  if (segments.length === 0) return null;
  const segment =
    segments.find((s) => Math.floor(s.start) === time) ??
    segments.find((s) => s.start <= time && time < s.end) ??
    segments.find((s) => s.start >= time) ??
    segments[segments.length - 1];
  const words = segment.words ?? [];
  const wordIndex = words.findIndex((w) => Math.floor(w.start) >= time);
  // No word starts at or after the mark: it falls inside the last word.
  return { segment, wordIndex: wordIndex >= 0 ? wordIndex : Math.max(0, words.length - 1) };
}
