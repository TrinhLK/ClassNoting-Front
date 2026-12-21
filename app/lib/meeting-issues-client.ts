import type { User } from "firebase/auth";
import { clientSummaryErrors, type MeetingNotice } from "./meeting-issues";

export const noticesChanged = "meeting-notices-changed";
const storageKey = (uid: string) => `meeting-notices:${uid}`;

export async function issueRequest<T>(user: User, path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${await user.getIdToken()}`);
  if (init?.body) headers.set("Content-Type", "application/json");
  const response = await fetch(path, { ...init, headers, cache: "no-store", signal: init?.signal ?? AbortSignal.timeout(10_000) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(response.status === 401 ? "Phiên đăng nhập đã hết hạn." : data.error || "Không kết nối được. Vui lòng thử lại.");
  return data;
}

export function localMeetingNotices(uid: string): MeetingNotice[] {
  try {
    const items: unknown = JSON.parse(localStorage.getItem(storageKey(uid)) || "[]");
    return Array.isArray(items) ? items.slice(0, 20) : [];
  } catch { return []; }
}

export function readLocalMeetingNotices(uid: string, ids: ReadonlySet<string>, readAt: number) {
  const items = localMeetingNotices(uid).map(notice => ids.has(notice.id) && !notice.readAt ? { ...notice, readAt } : notice);
  if (items.length) {
    try { localStorage.setItem(storageKey(uid), JSON.stringify(items)); }
    catch { /* The current view can still show the update. */ }
  }
  return items;
}

export async function saveClientSummaryFailure(user: User, meeting: { id: string; title: string }, code: keyof typeof clientSummaryErrors) {
  const id = crypto.randomUUID();
  try {
    await issueRequest(user, "/api/notifications", { method: "POST", body: JSON.stringify({ id, meetingId: meeting.id, code }) });
  } catch {
    try {
      const notice: MeetingNotice = { id, meetingId: meeting.id, meetingTitle: meeting.title,
        action: "full", code, message: clientSummaryErrors[code], createdAt: Date.now() };
      localStorage.setItem(storageKey(user.uid), JSON.stringify([notice, ...localMeetingNotices(user.uid)].slice(0, 20)));
    } catch { /* Recording failures must not prevent the original toast from appearing. */ }
  }
  window.dispatchEvent(new Event(noticesChanged));
}
