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

export function readOwnerMeetingView(user: User, id: string, refresh = false) {
  const key = `${user.uid}:${id}`;
  const now = Date.now();
  const cached = previews.get(key);
  if (!refresh && cached && cached.expires > now) return cached.result;
  for (const [key, entry] of previews) {
    if (entry.expires <= now || previews.size >= 4) previews.delete(key);
  }

  const result = fetchOwnerContent(user, id, "view=initial", AbortSignal.timeout(15000)).then(async response => {
    if (response.status === 404 || response.status === 403) return null;
    if (!response.ok) throw new Error(`Meeting unavailable (${response.status})`);
    return await response.json() as OwnerMeetingView;
  });
  previews.set(key, { expires: now + lifetime, result });
  const forget = () => { if (previews.get(key)?.result === result) previews.delete(key); };
  void result.then(meeting => { if (meeting?.status === "transcribing" || !meeting) forget(); }, forget);
  return result;
}
