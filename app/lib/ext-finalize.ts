import { getAdminDb } from "@/app/lib/firebase-admin";
import { MEETING_STATUS } from "@/app/lib/constants";
import { computeChatStats } from "@/app/lib/chat-stats";
import {
  getExtSession,
  loadExtHistory,
  listLiveSessions,
  patchExtSession,
  type ExtSession,
} from "@/app/lib/ext-sessions";
import { meetParagraphs } from "./meet-paragraphs";
import { saveMeetingContent, loadMeetingContent } from "./meeting-content";
import { mergeMeetingDocs } from "@/app/lib/meeting-merge";
import type { Meeting, Segment, Speaker } from "@/app/lib/db";

const SPEAKER_COLORS = [
  "bg-indigo-100 text-indigo-700",
  "bg-emerald-100 text-emerald-700",
  "bg-amber-100 text-amber-700",
  "bg-rose-100 text-rose-700",
  "bg-sky-100 text-sky-700",
  "bg-violet-100 text-violet-700",
];

export interface FinalizeResult {
  meetingId: string | null;
  /** true khi phiên không thu được gì → đóng session mà không tạo biên bản. */
  empty: boolean;
  counts: { segments: number; chat: number; participants: number };
}

export type WebRecording = Pick<Meeting, "title" | "createdAt" | "duration" | "segments" | "speakers" | "summary" | "objectives" | "language">
  & { audioUrl: string; recordingDraftId?: string };

/**
 * Kết xuất 1 phiên extension thành biên bản (gộp với doc bot nếu có).
 * Phiên rỗng (0 segments/chat/participants) thì chỉ đóng, không đẻ biên bản trống.
 */
export async function finalizeExtSession(
  session: ExtSession,
  ownerUid: string,
  recording?: WebRecording,
): Promise<FinalizeResult> {
  if (!recording) await patchExtSession(session.id, { status: "finalizing" });
  session = await loadExtHistory(session);
  const counts = {
    segments: session.liveSegments.length,
    chat: session.chatMessages.length,
    participants: session.participants.length,
  };
  const empty = !recording && counts.segments === 0 && counts.chat === 0 && counts.participants === 0;

  if (empty) {
    const id = session.meetingId || `ext_${session.id}`;
    const existing = (await getAdminDb().collection("meetings").doc(id).get()).data();
    const meetingId = existing?.userId === ownerUid ? id : null;
    await patchExtSession(session.id, { status: "ended", ...(meetingId ? { meetingId } : {}) });
    return { meetingId, empty: !meetingId, counts };
  }

  const nameOrder: string[] = [];
  for (const s of session.liveSegments) {
    const key = s.participantId ? `participant:${s.participantId}` : s.voiceId || s.speaker;
    if (!nameOrder.includes(key)) nameOrder.push(key);
  }
  const nameToId = new Map(nameOrder.map((n, i) => [n, `SPEAKER_${String(i).padStart(2, "0")}`]));
  const speakers: Speaker[] = nameOrder.map((n, i) => ({
    id: nameToId.get(n)!,
    name: session.liveSegments.find(s => (s.participantId ? `participant:${s.participantId}` : s.voiceId || s.speaker) === n)?.speaker || n,
    color: SPEAKER_COLORS[i % SPEAKER_COLORS.length],
  }));
  const segments: Segment[] = meetParagraphs(session.liveSegments).map((s) => ({
    id: s.id,
    speakerId: nameToId.get(s.participantId ? `participant:${s.participantId}` : s.voiceId || s.speaker) ?? "SPEAKER_00",
    start: s.start,
    end: s.end,
    text: s.text,
    uncertain: s.uncertain !== false,
    ...(s.words ? { words: s.words } : {}),
    ...(s.voiceId ? { voiceId: s.voiceId } : {}),
    ...(s.participantId ? { participantId: s.participantId } : {}),
    ...(s.speakerSource ? { speakerSource: s.speakerSource } : {}),
    revision: s.revision || 1,
  }));

  const meetingId =
    session.meetingId || `ext_${session.id}`;
  const incoming: Meeting = {
    id: meetingId,
    userId: ownerUid,
    title: session.title,
    createdAt: session.startedAt,
    duration: segments.length > 0 ? segments[segments.length - 1].end : 0,
    segments,
    speakers,
    summary: "",
    status: MEETING_STATUS.TRANSCRIBED,
    isDeleted: false,
    source: "extension",
    extensionSessionId: session.id,
    meetingUrl: session.meetingUrl,
    provider: session.provider,
    attendanceObservations: session.attendanceObservations || [],
    participants: session.participants,
    chatMessages: session.chatMessages,
    chatStats: computeChatStats(session.chatMessages, session.participants),
  };

  const ref = getAdminDb().collection("meetings").doc(meetingId);
  for (let attempt = 0; ; attempt++) {
    const snap = await ref.get();
    const existing = snap.exists ? await loadMeetingContent(snap.data() as Meeting) : null;
    if (existing && (existing.userId !== ownerUid || existing.isDeleted)) {
      throw Object.assign(new Error("Meeting unavailable"), { code: 9 });
    }
    if (recording && existing?.audioUrl && existing.audioUrl !== recording.audioUrl) {
      throw Object.assign(new Error("Meeting already has a recording"), { code: 9 });
    }
    const merged = mergeMeetingDocs(existing, incoming);
    const finalMeeting: Meeting = {
      ...existing,
      ...merged,
      isMinuteOnly: false,
      // The web recording supplies the timeline that matches its audio.
      ...(recording ? { recordingSavedAt: existing?.recordingSavedAt ?? Date.now() } : {}),
      ...(existing?.audioUrl && existing.extensionSessionId === session.id ? {
        createdAt: existing.createdAt,
        segments: existing.segments,
        speakers: existing.speakers,
        ...(recording?.recordingDraftId && !existing.recordingDraftId ? { recordingDraftId: recording.recordingDraftId } : {}),
      } : recording ? {
        ...recording,
        status: MEETING_STATUS.COMPLETED,
      } : {}),
    };
    try {
      await saveMeetingContent(finalMeeting, snap.updateTime ?? (snap.exists ? undefined : null));
      break;
    } catch (error) {
      if ((error as { code?: number }).code !== 9 || attempt === 2) throw error;
    }
  }
  await patchExtSession(session.id, { status: "ended", meetingId });
  // Meet accounts and VAD paragraphs are the default saved transcript.
  // Offline clustering is available through the explicit refinement action;
  // running it automatically adds unnamed voices outside the live speech.

  return { meetingId, empty: false, counts };
}

/** Phiên live quá lâu không heartbeat thì coi như mồ côi → tự kết xuất. */
export const STALE_SESSION_MS = 10 * 60 * 1000;

/**
 * Quét dọn phiên thiu của user (gọi lười trong các API extension mỗi khi đọc).
 * Trả về id các session đã tự đóng.
 */
export async function endStaleSessions(
  ownerUid: string,
  maxAgeMs: number = STALE_SESSION_MS
): Promise<string[]> {
  const now = Date.now();
  const live = await listLiveSessions(ownerUid);
  const ended: string[] = [];
  for (const s of live) {
    if (now - (s.updatedAt || s.startedAt) < maxAgeMs) continue;
    try {
      const full = (await getExtSession(s.id)) ?? s;
      await finalizeExtSession(full, ownerUid);
      ended.push(s.id);
    } catch (e) {
      console.warn("[ext/finalize] stale end failed:", s.id, e);
    }
  }
  return ended;
}
