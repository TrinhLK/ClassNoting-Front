import type { CollectionReference, DocumentData } from "firebase-admin/firestore";
import { getAdminDb } from "./firebase-admin";
import { checkRateLimit } from "./rate-limit";
import { type IssuePage, type MeetingIssue, type MeetingNotice, type MeetingNoticePage } from "./meeting-issues";

const noticeAccount = (uid: string) => getAdminDb().collection("server_meeting_notices").doc(uid);
const notices = (uid: string) => noticeAccount(uid).collection("items");
const reports = () => getAdminDb().collection("server_meeting_reports");
const pageSize = 20;

function alreadyExists(error: unknown) {
  const status = error as { code?: unknown; apiStatus?: unknown } | null;
  return status?.code === 6 || status?.apiStatus === "ALREADY_EXISTS";
}

export class MeetingIssueError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

async function ownedMeeting(uid: string, meetingId: string) {
  const doc = (await getAdminDb().collection("meetings").doc(meetingId).get()).data();
  if (!doc || doc.userId !== uid || doc.isDeleted) throw new MeetingIssueError("Không tìm thấy cuộc họp trong tài khoản của bạn.", 404);
  return typeof doc.title === "string" && doc.title.trim() ? doc.title.slice(0, 250) : "Cuộc họp chưa đặt tên";
}

export async function saveMeetingNotice(uid: string, event: Omit<MeetingNotice, "meetingTitle" | "createdAt" | "readAt">) {
  if (!checkRateLimit(`meeting-notice-write:${uid}`, 30, 60_000).allowed) return null;
  const meetingTitle = await ownedMeeting(uid, event.meetingId);
  const ref = notices(uid).doc(event.id);
  const notice = { ...event, meetingTitle, createdAt: Date.now() };
  try {
    await ref.create(notice);
    return notice;
  } catch (error) {
    if (!alreadyExists(error)) throw error;
    return (await ref.get()).data() as MeetingNotice;
  }
}

async function list<T extends { id: string }>(collection: CollectionReference<DocumentData>, cursor: string | null): Promise<IssuePage<T>> {
  let query = collection.orderBy("createdAt", "desc").limit(pageSize + 1);
  if (cursor) {
    const after = await collection.doc(cursor).get();
    if (!after.exists) throw new MeetingIssueError("Trang này đã thay đổi. Hãy tải lại danh sách.", 400);
    query = query.startAfter(after);
  }
  const page = (await query.get()).docs;
  const items = page.slice(0, pageSize).map(doc => ({ ...doc.data(), id: doc.id }) as T);
  return { items, nextCursor: page.length > pageSize ? items.at(-1)!.id : null };
}

export async function listMeetingNotices(uid: string, cursor: string | null): Promise<MeetingNoticePage> {
  const [page, account] = await Promise.all([list<MeetingNotice>(notices(uid), cursor), noticeAccount(uid).get()]);
  return { ...page, readThrough: account.data()?.readThrough ?? 0 };
}

export async function readMeetingNotices(uid: string, ids: string[]) {
  const db = getAdminDb();
  const ref = notices(uid);
  const docs = await db.getAll(...ids.map(id => ref.doc(id)));
  const readAt = Date.now();
  const unread = docs.filter(doc => doc.exists && !doc.data()?.readAt);
  if (unread.length) {
    const batch = db.batch();
    for (const doc of unread) batch.update(doc.ref, { readAt });
    await batch.commit();
  }
  return { readAt };
}

// A watermark reaches past the loaded pages without scanning or rewriting history.
export async function readAllMeetingNotices(uid: string) {
  const requestedAt = Date.now();
  const ref = noticeAccount(uid);
  return getAdminDb().runTransaction(async tx => {
    const previous = (await tx.get(ref)).data()?.readThrough ?? 0;
    const readThrough = Math.max(previous, requestedAt);
    if (readThrough > previous) tx.set(ref, { readThrough }, { merge: true });
    return { readThrough };
  });
}
export const listMeetingReports = (cursor: string | null) => list<MeetingIssue>(reports(), cursor);

export async function reportMeetingIssue(reporter: { uid: string; email?: string }, meetingId: string,
  description: string, reportId: string, errorId?: string, draftTitle?: string) {
  const meeting = (await getAdminDb().collection("meetings").doc(meetingId).get()).data();
  const localDraft = !meeting && !!draftTitle;
  if (!localDraft && (!meeting || meeting.userId !== reporter.uid || meeting.isDeleted)) {
    throw new MeetingIssueError("Không tìm thấy cuộc họp trong tài khoản của bạn.", 404);
  }
  const title = localDraft ? draftTitle : meeting?.title;
  const meetingTitle = typeof title === "string" && title.trim() ? title.trim().slice(0, 250) : "Cuộc họp chưa đặt tên";
  const errorDoc = errorId ? (await notices(reporter.uid).doc(errorId).get()).data() as MeetingNotice | undefined : undefined;
  const relatedError = errorDoc?.meetingId === meetingId ? errorDoc : undefined;
  const ref = reports().doc(reportId);
  const report: MeetingIssue = {
    id: ref.id, meetingId, meetingTitle, reporterUid: reporter.uid, reporterEmail: reporter.email ?? "",
    description, createdAt: Date.now(), ...(localDraft ? { localDraft } : {}), ...(relatedError ? { relatedError } : {}),
  };
  try {
    await ref.create(report);
  } catch (error) {
    if (!alreadyExists(error)) throw error;
    const previous = (await ref.get()).data();
    if (previous?.reporterUid !== reporter.uid || previous.meetingId !== meetingId || previous.description !== description) {
      throw new MeetingIssueError("Mã báo cáo đã được sử dụng.", 409);
    }
  }
  return report.id;
}

export async function reviewMeetingIssue(id: string) {
  const ref = reports().doc(id);
  return getAdminDb().runTransaction(async tx => {
    const report = (await tx.get(ref)).data();
    if (!report) throw new MeetingIssueError("Không tìm thấy báo cáo.", 404);
    if (typeof report.reviewedAt === "number") return report.reviewedAt;
    const reviewedAt = Date.now();
    tx.update(ref, { reviewedAt });
    return reviewedAt;
  });
}

export async function readIssueBody(req: Request): Promise<Record<string, unknown>> {
  const reader = req.body?.getReader();
  if (!reader) throw new MeetingIssueError("Thiếu dữ liệu.", 400);
  let size = 0;
  let text = "";
  const decoder = new TextDecoder();
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 16_384) {
      await reader.cancel().catch(() => {});
      throw new MeetingIssueError("Nội dung gửi quá dài.", 413);
    }
    text += decoder.decode(value, { stream: true });
  }
  try {
    const input = JSON.parse(text + decoder.decode());
    if (input && typeof input === "object" && !Array.isArray(input)) return input;
  } catch { /* Return the same validation message for malformed JSON. */ }
  throw new MeetingIssueError("Dữ liệu gửi không hợp lệ.", 400);
}
