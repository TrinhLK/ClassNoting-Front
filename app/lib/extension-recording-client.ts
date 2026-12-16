import type { Meeting } from "./db";

export async function saveExtensionRecording(sessionId: string, meeting: Meeting, token: string) {
  const res = await fetch("/api/extension/recording", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ ...meeting, sessionId }),
  });
  const result = await res.json().catch(() => ({}));
  if (!res.ok || typeof result.meetingId !== "string") {
    throw new Error(result.error || "Không thể lưu bản ghi Meet.");
  }
  return result.meetingId as string;
}

export async function loadExtensionActivity(sessionId: string, token: string) {
  const res = await fetch(`/api/extension/recording?sessionId=${encodeURIComponent(sessionId)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error("Không thể tải hoạt động Meet.");
  return await res.json() as Pick<Meeting, "chatMessages" | "participants" | "attendanceObservations">;
}
