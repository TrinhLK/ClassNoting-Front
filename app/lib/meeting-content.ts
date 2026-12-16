import type { Timestamp } from "firebase-admin/firestore";
import { getAdminDb } from "./firebase-admin";
import type { Meeting } from "./db";
import { buildSharePreview, type SharePreviewRow } from "./share-preview";

type ContentPage = Partial<Pick<Meeting, "segments" | "chatMessages" | "attendanceObservations" | "participants">>;
type ContentIndex = {
  transcript: { index: number; start: number; end: number }[];
  chat: number[];
  chatCount: number;
};
export type PagedMeeting = Meeting & {
  contentGeneration?: string;
  contentIndex?: ContentIndex;
  sharePreview?: { generation: string; rows: SharePreviewRow[] };
};

export function indexMeetingContent(pages: (ContentPage & { index: number })[]): ContentIndex {
  const transcript: ContentIndex["transcript"] = [];
  const chat: number[] = [];
  let chatCount = 0;
  for (const page of pages) {
    if (page.segments?.length) {
      transcript.push({
        index: page.index,
        start: Math.min(...page.segments.map(segment => segment.start)),
        end: Math.max(...page.segments.map(segment => Math.max(segment.end, segment.start))),
      });
    }
    if (page.chatMessages?.length) {
      chat.push(page.index);
      chatCount += page.chatMessages.length;
    }
  }
  return { transcript, chat, chatCount };
}

/** Keep large meetings below the Firestore document limit without discarding history. */
export async function saveMeetingContent(meeting: Meeting, expectedVersion?: Timestamp | null) {
  const ref = getAdminDb().collection("meetings").doc(meeting.id);
  const persist = (data: Record<string, unknown>) => expectedVersion !== undefined
    ? getAdminDb().runTransaction(async tx => {
      const current = await tx.get(ref);
      if (expectedVersion === null ? current.exists : !current.updateTime?.isEqual(expectedVersion)) {
        throw Object.assign(new Error("Meeting changed while saving content"), { code: 9 });
      }
      if (current.exists) tx.update(ref, data);
      else tx.set(ref, data);
    })
    : ref.set(data);
  const clean = JSON.parse(JSON.stringify(meeting)) as Meeting;
  if (Buffer.byteLength(JSON.stringify(clean)) < 700_000 && !meeting.contentPaged) {
    await persist(clean as unknown as Record<string, unknown>); return;
  }
  const generation = crypto.randomUUID();
  const pages: ContentPage[] = [];
  for (const key of ["segments", "chatMessages", "attendanceObservations", "participants"] as const) {
    const rows = clean[key] || [];
    let chunk: typeof rows = [];
    let bytes = 0;
    for (const row of rows) {
      const size = Buffer.byteLength(JSON.stringify(row));
      if (chunk.length && (bytes + size > 500_000 || chunk.length >= 50)) {pages.push({[key]:chunk});chunk=[];bytes=0;}
      chunk.push(row as never);bytes+=size;
    }
    if (chunk.length) pages.push({[key]:chunk});
  }
  for (let i = 0; i < pages.length; i += 400) {
    const batch = getAdminDb().batch();
    pages.slice(i, i + 400).forEach((p, j) => batch.set(ref.collection("content").doc(`${generation}_${i + j}`), { ...p, generation, index: i + j }));
    await batch.commit();
  }
  // Publish the generation only after all pages exist. Old pages remain recoverable.
  await persist({ ...clean, participants: (clean.participants || []).slice(-200), attendanceObservations: [], segments: clean.segments.slice(-20), chatMessages: (clean.chatMessages || []).slice(-20), contentPaged: true, contentGeneration: generation, contentIndex: indexMeetingContent(pages.map((page, index) => ({ ...page, index }))), sharePreview: { generation, rows: buildSharePreview(clean.segments) } });
}

export async function loadMeetingContent<T extends Meeting>(meeting: T): Promise<T> {
  if (!meeting.contentPaged) return meeting;
  const generation = (meeting as PagedMeeting).contentGeneration;
  const pages = await getAdminDb().collection("meetings").doc(meeting.id).collection("content").where("generation", "==", generation).get();
  const rows = pages.docs.map(d => d.data()).sort((a, b) => a.index - b.index);
  return { ...meeting, participants: rows.some(r => r.participants) ? rows.flatMap(r => r.participants || []) : meeting.participants, segments: rows.flatMap(r => r.segments || []), chatMessages: rows.flatMap(r => r.chatMessages || []), attendanceObservations: rows.flatMap(r => r.attendanceObservations || []) };
}

async function readIndexedPages<K extends "segments" | "chatMessages">(
  meeting: PagedMeeting, field: K, indexes: number[] | undefined,
): Promise<NonNullable<Meeting[K]>> {
  const db = getAdminDb();
  const ref = db.collection("meetings").doc(meeting.id).collection("content");
  const generation = meeting.contentGeneration;
  const data = indexes
    ? indexes.length > 0
      ? await db.getAll(...indexes.map(index => ref.doc(`${generation}_${index}`)))
      : []
    : (await ref.where("generation", "==", generation).select(field, "index").get()).docs;
  return data.flatMap(snapshot => {
    const page = snapshot.data();
    return page ? [page] : [];
  }).sort((a, b) => a.index - b.index).flatMap(page => page[field] ?? []) as NonNullable<Meeting[K]>;
}

export async function loadTranscriptWindow(meeting: PagedMeeting, start: number, end: number) {
  const indexes = meeting.contentIndex?.transcript
    .filter(page => page.start < end && page.end >= start)
    .map(page => page.index);
  const segments = meeting.contentPaged ? await readIndexedPages(meeting, "segments", indexes) : meeting.segments ?? [];
  return segments.filter(segment => segment.start < end && (segment.start >= start || segment.end > start))
    .sort((a, b) => a.start - b.start);
}

export async function loadMeetingChatContent(meeting: PagedMeeting) {
  if (!meeting.contentPaged) return meeting.chatMessages ?? [];
  return readIndexedPages(meeting, "chatMessages", meeting.contentIndex?.chat);
}
