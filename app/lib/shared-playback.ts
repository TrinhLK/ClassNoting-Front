import type { ChatMessage, Segment } from "./db";
import type { ParticipantSummary } from "./reports/participant-report";

export const SHARED_TRANSCRIPT_WINDOW = 600;

export type SharedTranscriptPage = { segments: Segment[] };
export type SharedChat = { chatMessages: ChatMessage[] };
export type SharedAttendance = { sharedAttendance: ParticipantSummary[]; totalComments: number };
export type SharedPlayback = { chatCount: number | null; participantCount: number | null; pageCount: number };
