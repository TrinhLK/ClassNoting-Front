import type { Segment } from "./mockData";

export const SHARE_PREVIEW_SECONDS = 60;
const SHARE_PREVIEW_ROWS = 24;

export type SharePreviewRow = Pick<Segment, "id" | "speakerId" | "start" | "text">;

export function buildSharePreview(segments: Segment[]): SharePreviewRow[] {
  return segments
    .filter(segment => segment.start >= 0 && segment.start < SHARE_PREVIEW_SECONDS && segment.text?.trim())
    .sort((a, b) => a.start - b.start)
    .slice(0, SHARE_PREVIEW_ROWS)
    .map(({ id, speakerId, start, text }) => ({ id, speakerId, start, text: text.slice(0, 600) }));
}
