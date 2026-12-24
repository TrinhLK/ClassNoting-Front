/** Shared by the Gemini route and the screens that explain why AI stopped. */
export const SYSTEM_BALANCE_EMPTY = "Số dư Gemini dùng chung của EzNoting đã hết. Hãy liên kết Gemini API key của bạn trong Thiết lập tài khoản để tiếp tục dùng AI.";
export const PERSONAL_BALANCE_EMPTY = "Gemini API key của bạn đã hết số dư. Hãy nạp thêm trong Google AI Studio hoặc đổi key khác trong Thiết lập tài khoản.";

const balanceCodes = ["AI_BALANCE_EMPTY", "PERSONAL_AI_BALANCE_EMPTY"];
const geminiSettingsCodes = [...balanceCodes, "PERSONAL_AI_ERROR", "AI_CONFIG"];

const errorCode = (error: unknown) => (error as { code?: unknown } | null)?.code;
export const isBalanceEmpty = (error: unknown) => balanceCodes.includes(String(errorCode(error)));
/** The user can fix these by linking or changing their own Gemini key. */
export const needsGeminiKey = (error: unknown) => geminiSettingsCodes.includes(String(errorCode(error)));

/** Text for a live insight that failed. The recorder keeps the transcript and tries again. */
export function liveInsightError(error: unknown): string {
  const reason = needsGeminiKey(error) && error instanceof Error ? error.message : "Chưa tóm tắt được đoạn này.";
  return `${reason} EzNoting sẽ tự tóm tắt lại đoạn này.`;
}

/** 30 s, 1 min, 2 min, then every 5 min. */
export const liveRetryDelay = (failures: number) => Math.min(30_000 * 2 ** Math.max(0, failures - 1), 300_000);
