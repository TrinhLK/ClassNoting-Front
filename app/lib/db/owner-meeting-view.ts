import type { User } from "firebase/auth";
import type { Meeting } from "./meetingDb";
import type { SharedPlayback } from "../shared-playback";
import { auth } from "../firebase";

export type OwnerMeetingView = Meeting & { playback?: SharedPlayback };

export async function fetchOwnerContent(user: User, id: string, query?: string, signal?: AbortSignal) {
  const token = await user.getIdToken();
  return fetch(`/api/meetings/${encodeURIComponent(id)}/content${query ? `?${query}` : ""}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
    signal,
  });
}

export async function restoreOwnerTranscript(meeting: Meeting) {
  const user = auth.currentUser;
  if (!user || user.uid !== meeting.userId) throw new Error("Vui lòng đăng nhập lại");
  const token = await user.getIdToken();
  const response = await fetch(`/api/meetings/${encodeURIComponent(meeting.id)}/content`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      segments: meeting.segments, speakers: meeting.speakers,
      summary: meeting.summary ?? "", restoreStatus: meeting.status,
    }),
  });
  if (!response.ok) throw new Error("Không thể lưu bản khôi phục cuộc họp");
}

// Share the in-flight initial request between the card and the detail route.
const previews = new Map<string, { expires: number; result: Promise<OwnerMeetingView | null> }>();
const lifetime = 8_000;
let opening: Pick<Meeting, "id" | "userId" | "title"> | undefined;

export function startOpeningMeeting({ id, userId, title }: Meeting) {
  opening = { id, userId, title };
}

export function getOpeningMeetingTitle(id: string, uid: string | undefined) {
  return opening?.id === id && opening.userId === uid ? opening.title : undefined;
}

const FIRST_PAGE = "view=transcript&page=0";
// Full first transcript window, started as soon as the initial view says it is needed.
const firstPages = new Map<string, { expires: number; result: Promise<unknown> }>();

function startFirstPage(user: User, id: string) {
  const key = `${user.uid}:${id}`;
  const now = Date.now();
  const cached = firstPages.get(key);
  if (cached && cached.expires > now) return;
  for (const [entryKey, entry] of firstPages) {
    if (entry.expires <= now || firstPages.size >= 4) firstPages.delete(entryKey);
  }
  const result = fetchOwnerContent(user, id, FIRST_PAGE, AbortSignal.timeout(15000)).then(async response => {
    if (!response.ok) throw new Error(`Transcript unavailable (${response.status})`);
    return await response.json() as unknown;
  });
  firstPages.set(key, { expires: now + lifetime, result });
  const forget = () => { if (firstPages.get(key)?.result === result) firstPages.delete(key); };
  void result.catch(forget);
}

/** Read one section, reusing the first transcript window if it is already on its way. */
export async function fetchOwnerSection(user: User, id: string, query: string, signal: AbortSignal) {
  const key = `${user.uid}:${id}`;
  const cached = query === FIRST_PAGE ? firstPages.get(key) : undefined;
  if (cached && cached.expires > Date.now()) {
    firstPages.delete(key);
    try {
      return Response.json(await cached.result);
    } catch {
      // Fall through to a fresh request.
    }
  }
  return fetchOwnerContent(user, id, query, signal);
}

/**
 * `contentPaged` is a hint from the dashboard list: when the meeting is known to be paged,
 * the first transcript window is requested together with the initial view instead of after it.
 */
export function readOwnerMeetingView(user: User, id: string, refresh = false, hint?: { contentPaged?: boolean }) {
  const key = `${user.uid}:${id}`;
  const now = Date.now();
  const cached = previews.get(key);
  if (!refresh && cached && cached.expires > now) return cached.result;
  for (const [entryKey, entry] of previews) {
    if (entry.expires <= now || previews.size >= 4) previews.delete(entryKey);
  }

  if (refresh) firstPages.delete(key);
  if (hint?.contentPaged) startFirstPage(user, id);
  const result = fetchOwnerContent(user, id, "view=initial", AbortSignal.timeout(15000)).then(async response => {
    if (response.status === 404 || response.status === 403) return null;
    if (!response.ok) throw new Error(`Meeting unavailable (${response.status})`);
    const meeting = await response.json() as OwnerMeetingView;
    // The initial view only carries a short preview: fetch the real first window right away.
    if (meeting.playback?.firstPagePreview) startFirstPage(user, id);
    return meeting;
  });
  previews.set(key, { expires: now + lifetime, result });
  const forget = () => { if (previews.get(key)?.result === result) previews.delete(key); };
  void result.then(meeting => { if (meeting?.status === "transcribing" || !meeting) forget(); }, forget);
  return result;
}
