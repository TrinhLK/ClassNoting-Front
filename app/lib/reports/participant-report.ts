import type { Meeting, ChatMessage, Segment, MeetingParticipant } from '../db';
import { attendanceIntervals, participantKey, type ParticipantAttendance } from '../attendance';

export interface ParticipantReportRow extends ParticipantAttendance {
  name: string;
  messages: ChatMessage[];
  speech: Segment[];
  speakingSeconds: number;
}
function normalizeName(name: string) {
  return name.normalize("NFC").trim().replace(/\s+/g, " ").toLocaleLowerCase("vi");
}

function unionSeconds(segments: Segment[]) {
  let end = 0;
  let total = 0;
  for (const segment of [...segments].sort((a, b) => a.start - b.start)) {
    if (!Number.isFinite(segment.start) || !Number.isFinite(segment.end)) continue;
    const start = Math.max(0, segment.start);
    const next = Math.max(start, segment.end);
    total += Math.max(0, next - Math.max(start, end));
    end = Math.max(end, next);
  }
  return total;
}

export function buildParticipantReport(meeting: Meeting, { rosterOnly = false } = {}): ParticipantReportRow[] {
  const rows = new Map<string, ParticipantReportRow>();
  for (const attendance of attendanceIntervals(meeting.participants ?? [], meeting.attendanceObservations ?? [])) {
    rows.set(attendance.key, {
      ...attendance,
      name: attendance.participant.displayName || attendance.participant.name,
      messages: [],
      speech: [],
      speakingSeconds: 0,
    });
  }

  const resolve = (name: string, id?: string): ParticipantReportRow | undefined => {
    if (id && rows.has(`id:${id}`)) return rows.get(`id:${id}`);
    if (!id) {
      const normalized = normalizeName(name);
      const matches = [...rows.values()].filter(row =>
        normalizeName(row.name) === normalized || normalizeName(row.participant.name) === normalized);
      if (matches.length === 1) return matches[0];
      if (matches.length > 1) name += " (chưa ghép ID)";
    }
    if (rosterOnly) return undefined;

    const participant: MeetingParticipant = id ? { name, id } : { name };
    const key = participantKey(participant);
    if (!rows.has(key)) {
      rows.set(key, { key, participant, name, intervals: [], observedSeconds: null, messages: [], speech: [], speakingSeconds: 0 });
    }
    return rows.get(key);
  };

  for (const message of meeting.chatMessages ?? []) {
    if (message.text.trim()) resolve(message.sender || "Chưa xác định", message.participantId)?.messages.push(message);
  }
  const names = new Map((meeting.speakers ?? []).map(speaker => [speaker.id, speaker.name]));
  for (const segment of meeting.segments ?? []) {
    if (!segment.text.trim() || (rosterOnly && segment.uncertain)) continue;
    const participantId = segment.speakerSource === "manual" || segment.manuallyEdited ? undefined : segment.participantId;
    resolve(names.get(segment.speakerId) || "Chưa xác định", participantId)?.speech.push(segment);
  }
  for (const row of rows.values()) row.speakingSeconds = unionSeconds(row.speech);
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name, "vi") || a.key.localeCompare(b.key));
}

export interface ParticipantSummary {
  name: string;
  observedSeconds: number | null;
  firstSeen?: number;
  lastSeen?: number;
  commentCount: number;
  comments?: Pick<ChatMessage, "text" | "timestamp">[];
  speakingSeconds: number | null;
}

/** Keep the roster separate from unmatched chat and transcript speaker labels. */
export function summarizeParticipants(meeting: Meeting): ParticipantSummary[] {
  return buildParticipantReport(meeting, { rosterOnly: true }).map(({ name, observedSeconds, intervals, messages, speech, speakingSeconds }) => ({
    name,
    observedSeconds,
    firstSeen: intervals[0]?.start,
    lastSeen: intervals.at(-1)?.lastSeen,
    commentCount: messages.length,
    ...(messages.length > 0 ? { comments: messages.map(({ text, timestamp }) => ({ text, timestamp })) } : {}),
    speakingSeconds: speech.length ? speakingSeconds : null,
  }));
}
