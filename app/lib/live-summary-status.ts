export const LIVE_SUMMARY_INTERVAL_MS = 45_000;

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
