import type { Meeting } from "./db";
import type { DraftMeta } from "./indexedDB";

export const DRAFT_RETENTION_MS = 12 * 60 * 60 * 1000;

/**
 * Whether the local draft is already saved as this cloud meeting. `whileSummarizing` also
 * accepts a saved meeting that is being re-summarized: it must not reappear as a separate
 * draft card, but its local backup is only cleaned up once the meeting is completed again.
 */
export function isSavedDraft(draft: DraftMeta, meeting: Meeting, { whileSummarizing = false } = {}) {
  const saved = meeting.status === "completed" || (whileSummarizing && meeting.status === "summarizing");
  if (draft.status !== "draft" || draft.userId !== meeting.userId || meeting.isDeleted
    || meeting.isMinuteOnly || !saved || !meeting.audioUrl) return false;
  if (draft.audioUrl && draft.audioUrl === meeting.audioUrl) return true;
  if (meeting.recordingDraftId) return meeting.recordingDraftId === draft.id;
  if (draft.id === meeting.id) return true;

  // Older recordings may have no shared ID. Require the same recording timeline
  // and matching transcript evidence. Generic titles and duration can coincide.
  if (!draft.createdAt || meeting.createdAt !== draft.createdAt || draft.duration <= 0
    || meeting.duration !== draft.duration) return false;
  const segmentKey = (segment: Meeting["segments"][number]) =>
    JSON.stringify([segment.start, segment.end, (segment.text ?? "").trim()]);
  const textSegments = (draft.segments ?? []).filter(segment => (segment.text ?? "").trim().length >= 15);
  if (textSegments.length < 3) return false;
  const keys = new Set(textSegments.map(segmentKey));
  const overlap = new Set((meeting.segments ?? []).filter(segment => keys.has(segmentKey(segment))).map(segmentKey));
  return overlap.size >= 3;
}
