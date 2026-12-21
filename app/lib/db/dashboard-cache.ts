import type { Meeting } from "./meetingDb";

// The last dashboard list, kept on this device so a reload can paint it immediately
// while the fresh list is read. Only list metadata is stored, never transcript content.
const PREFIX = "eznoting:dashboard:v1:";
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ROWS = 300;

type Stored = { at: number; meetings: Meeting[] };

function storage() {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

export function readStoredDashboard(uid: string): Meeting[] | undefined {
  try {
    const raw = storage()?.getItem(PREFIX + uid);
    if (!raw) return undefined;
    const stored = JSON.parse(raw) as Stored;
    if (!Array.isArray(stored.meetings) || Date.now() - stored.at > MAX_AGE_MS) return undefined;
    return stored.meetings.filter((meeting) => meeting?.id && meeting.userId === uid);
  } catch {
    return undefined;
  }
}

export function storeDashboard(uid: string, meetings: Meeting[]) {
  try {
    const rows = meetings
      .slice(0, MAX_ROWS)
      .map((meeting) => ({ ...meeting, segments: [], speakers: [] }));
    storage()?.setItem(
      PREFIX + uid,
      JSON.stringify({ at: Date.now(), meetings: rows } satisfies Stored),
    );
  } catch {
    // Storage full or blocked: the dashboard still works without the stored copy.
  }
}

export function clearStoredDashboards() {
  const store = storage();
  if (!store) return;
  try {
    for (let i = store.length - 1; i >= 0; i--) {
      const key = store.key(i);
      if (key?.startsWith(PREFIX)) store.removeItem(key);
    }
  } catch {
    // Nothing else to clear.
  }
}
