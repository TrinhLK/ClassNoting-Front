export const LIVE_SUMMARY_INTERVAL_MS = 30_000;

// Prefer complete recent updates. A cut in the middle can lose the subject
// or turn a tentative proposal into a decision.
export function liveContext(items: string[]) {
  const context: string[] = [];
  let remaining = 360;
  for (const summary of items.slice(-3).reverse()) {
    const text = summary.trim();
    if (!text) continue;
    if (text.length > remaining && context.length) break;
    const fragment = text.slice(0, remaining);
    const lastSentence = fragment.lastIndexOf(". ");
    context.unshift(text.length > remaining && lastSentence > 0 ? fragment.slice(0, lastSentence + 1) : fragment);
    remaining -= fragment.length + 1;
    if (remaining <= 0) break;
  }
  return context.join("\n");
}

// Keep the remainder queued even when one ASR paragraph exceeds the window.
export function liveBatchLength(text: string) {
  const limit = 1200;
  if (text.length <= limit) return text.length;
  const line = text.lastIndexOf("\n", limit);
  if (line >= limit / 2) return line + 1;
  const word = text.lastIndexOf(" ", limit);
  if (word >= limit / 2) return word + 1;
  return /[\uD800-\uDBFF]/.test(text[limit - 1]) ? limit - 1 : limit;
}

export type LiveSummaryIssue = {
  message: string;
  retryAt?: number;
  automatic: boolean;
  settings?: "gemini" | "minutes";
  requestId?: string;
};

export function liveSummaryIssue(value: unknown, failures: number): LiveSummaryIssue {
  const error = (value ?? {}) as { code?: string; status?: number; retryAt?: number; requestId?: string };
  const requestId = typeof error.requestId === "string" && /^[a-f\d-]{36}$/i.test(error.requestId) ? error.requestId : undefined;
  const retryAt = typeof error.retryAt === "number" && Number.isFinite(error.retryAt) ? error.retryAt : undefined;
  const later = Date.now() + Math.min(LIVE_SUMMARY_INTERVAL_MS * 2 ** (failures - 1), 180_000);
  const automatic = failures <= 3;
  if (error.code === "AI_DAILY_LIMIT") {
    return { message: "Đã hết hạn mức AI trong ngày. Tóm tắt trực tiếp tạm dừng.", retryAt, automatic: false, requestId };
  }
  if (error.code === "AI_QWEN_BUSY") {
    return { message: "VPS đang xử lý yêu cầu khác. Tóm tắt trực tiếp sẽ thử lại.", retryAt: Math.max(retryAt ?? 0, later), automatic, requestId };
  }
  if (error.code === "AI_QWEN_OFFLINE_GEMINI_LIMIT") {
    return { message: "VPS chưa kết nối được và Gemini dự phòng đã hết hạn mức ngày. Tóm tắt sẽ thử lại khi VPS phục hồi.",
      retryAt: later, automatic: true, requestId };
  }
  if (error.status === 429 || error.code === "AI_USAGE_LIMIT") {
    return { message: error.code === "AI_USAGE_LIMIT"
      ? "EzNoting đang giới hạn số lượt tóm tắt."
      : "Gemini đang giới hạn số lượt tóm tắt.",
    retryAt: Math.max(retryAt ?? 0, later), automatic, requestId };
  }
  if (error.code === "PERSONAL_AI_ERROR" || error.code === "AI_CONFIG" || error.code === "AI_SYSTEM_PAUSED") {
    return { message: "Tóm tắt trực tiếp tạm dừng. Hãy kiểm tra key và hạn mức Gemini.",
      automatic: false, settings: "gemini", requestId };
  }
  if (error.code === "PREMIUM_MINUTES_REQUIRED") {
    return { message: "Tóm tắt trực tiếp cần đủ số phút sử dụng AI.", automatic: false, settings: "minutes", requestId };
  }
  if (error.status === 401 || error.status === 403) {
    return { message: "Không xác thực được phiên AI. Hãy kiểm tra tài khoản đang đăng nhập.", automatic: false, requestId };
  }
  return { message: "Dịch vụ tóm tắt trực tiếp đang gián đoạn.", retryAt: later, automatic, requestId };
}
