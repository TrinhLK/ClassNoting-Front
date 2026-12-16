import { auth } from "./firebase";

export async function minuteRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error("Vui lòng đăng nhập.");
  const res = await fetch(path, {
    ...init,
    cache: "no-store",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || "Không thể tải số phút sử dụng.");
  return body;
}

export function checkMeetingPremium(id: string, action: "export" | "share", includeAttendance?: boolean) {
  return minuteRequest<{ ok: boolean; token?: string }>(`/api/meetings/${encodeURIComponent(id)}/premium`, {
    method: "POST",
    body: JSON.stringify({ action, includeAttendance }),
  });
}


export function getShareAttendanceSetting(id: string) {
  return minuteRequest<{ includeAttendance: boolean }>(`/api/meetings/${encodeURIComponent(id)}/premium`);
}
