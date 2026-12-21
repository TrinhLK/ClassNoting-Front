import { auth } from "./firebase";

const TICKET_TIMEOUT_MS = 8_000;

/**
 * Xin vé ASR cho một lần kết nối WebSocket. Trả null khi chưa đăng nhập hoặc
 * API lỗi: hook vẫn kết nối (server ở chế độ log nhận kết nối không vé; ở chế độ
 * enforce, kết nối bị từ chối rồi đi vào nhánh thử lại có backoff sẵn có).
 */
export async function fetchAsrTicket(): Promise<string | null> {
  try {
    const token = await auth.currentUser?.getIdToken();
    if (!token) return null;
    const response = await fetch("/api/asr/ticket", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(TICKET_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const data = await response.json().catch(() => null);
    return typeof data?.ticket === "string" ? data.ticket : null;
  } catch {
    return null;
  }
}
