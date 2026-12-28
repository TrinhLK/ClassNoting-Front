import { describe, expect, it } from "vitest";
import { findTranscriptTarget, parseTimestamp, replaceTimestamps, splitTimestamps } from "@/app/lib/transcript-jump";
import { mockSegment } from "@/tests/helpers/fixtures";

const word = (text: string, start: number, end: number) => ({ word: text, start, end });

describe("timestamps", () => {
  it("reads minutes, long meetings and hours", () => {
    expect(parseTimestamp("[33:31]")).toBe(2011);
    expect(parseTimestamp("[123:05]")).toBe(7385);
    expect(parseTimestamp("[1:02:03]")).toBe(3723);
    expect(parseTimestamp("[đề xuất]")).toBeNull();
    expect(parseTimestamp("lúc [33:31]")).toBeNull();
  });

  it("finds marks inside text", () => {
    expect(splitTimestamps("a [00:05] b")).toEqual(["a ", "[00:05]", " b"]);
    expect(replaceTimestamps("x [01:00]", (mark, seconds) => `${mark}=${seconds}`)).toBe("x [01:00]=60");
  });
});

describe("findTranscriptTarget", () => {
  const before = mockSegment({ id: "a", start: 2000, end: 2011.3, words: [word("một", 2000, 2005), word("hai", 2005, 2011.3)] });
  const at = mockSegment({ id: "b", start: 2011.6, end: 2030, words: [word("ba", 2011.6, 2012), word("bốn", 2020.4, 2021)] });
  const segments = [before, at];

  it("prefers the segment that starts within the marked second", () => {
    expect(findTranscriptTarget(segments, 2011)).toEqual({ segment: at, wordIndex: 0 });
  });
  it("picks the word at a mark in the middle of a segment", () => {
    expect(findTranscriptTarget(segments, 2020)).toEqual({ segment: at, wordIndex: 1 });
    expect(findTranscriptTarget(segments, 2025)).toEqual({ segment: at, wordIndex: 1 });
  });
  it("uses the next segment for a silence and the last one past the end", () => {
    expect(findTranscriptTarget(segments, 10)?.segment).toBe(before);
    expect(findTranscriptTarget(segments, 9000)?.segment).toBe(at);
  });
  it("handles segments without words and an empty transcript", () => {
    expect(findTranscriptTarget([mockSegment({ words: [] })], 2)?.wordIndex).toBe(0);
    expect(findTranscriptTarget([], 2)).toBeNull();
  });
});
