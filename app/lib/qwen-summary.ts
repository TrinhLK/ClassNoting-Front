import { setTimeout as delay } from "node:timers/promises";
import { AiAccountError } from "./ai-account";
import { stripCjk, stripThinking } from "./text";
import type { ModelTask } from "./secure-summary";

const API_BASE = "https://llm.noting.io.vn/v1";
const MAX_BODY_BYTES = 10_000;
const encoder = new TextEncoder();
const unavailableStatuses = [502, 503, 521, 522, 523];

type Mode = "segment" | "full";
type Reserve = (bytes: number, outputTokens: number) => Promise<void>;

class QwenUnavailable extends Error {}

const invalidOutput = () => new AiAccountError("AI_OUTPUT_INVALID", "Qwen4 chưa tạo được kết quả đủ và hợp lệ.", 422);
const qwenTimeout = () => new AiAccountError("AI_TIMEOUT", "Qwen4 chưa hoàn tất trong thời gian chờ.", 504);

export function qwenSummary(mode: Mode, requestId: string, signal: AbortSignal, reserve: Reserve) {
  const clientId = process.env.QWEN_ACCESS_CLIENT_ID;
  const clientSecret = process.env.QWEN_ACCESS_CLIENT_SECRET;
  if (process.env.QWEN_API_BASE_URL?.replace(/\/$/, "") !== API_BASE || !clientId || !clientSecret) {
    throw new AiAccountError("AI_QWEN_CONFIG", "Cấu hình truy cập Qwen4 chưa đầy đủ.", 503);
  }


  return {
    async generate(task: ModelTask) {
      const maxTokens = task.quick ? 180 : mode === "segment" ? 300 : 1024;
      const body = JSON.stringify({
        model: "qwen4-35b-a3b",
        messages: [{ role: "system", content: task.system }, { role: "user", content: task.data }],
        max_tokens: maxTokens,
        temperature: 0.1,
        ...(task.responseFormat ? { response_format: { type: "json_object" } } : {}),
      });
      const bytes = encoder.encode(body).byteLength;
      if (bytes > MAX_BODY_BYTES) throw new AiAccountError("AI_INPUT_TOO_LARGE", "Đoạn nguồn vượt giới hạn mỗi lượt của Qwen4.", 413);
      await reserve(bytes, maxTokens);

      for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(mode === "segment" ? 35_000 : 105_000)]);
        let response: Response;
        try {
          response = await fetch(`${API_BASE}/chat/completions`, {
            method: "POST",
            signal: deadline,
            redirect: "manual",
            headers: {
              "Content-Type": "application/json",
              "User-Agent": "EzNoting-Qwen4/1.0",
              "CF-Access-Client-Id": clientId,
              "CF-Access-Client-Secret": clientSecret,
            },
            body,
          });
        } catch {
          signal.throwIfAborted();
          if (deadline.aborted) throw qwenTimeout();
          throw new QwenUnavailable("network");
        }
        if (response.status === 429) {
          await response.body?.cancel().catch(() => {});
          const retryAfter = response.headers.get("retry-after");
          const seconds = retryAfter && /^\d+$/.test(retryAfter) ? Math.min(Number(retryAfter), 30) : 15;
          if (!task.quick && mode === "full" && attempt < 2) {
            await delay(seconds * 1000, undefined, { signal });
            continue;
          }
          throw new AiAccountError("AI_QWEN_BUSY", "VPS đang xử lý yêu cầu khác. Hãy đợi rồi thử lại.", 429, Date.now() + seconds * 1000);
        }
        if (!response.ok) {
          const message = response.status === 503
            ? await response.json().then(result => result?.error?.message).catch(() => undefined)
            : undefined;
          await response.body?.cancel().catch(() => {});
          signal.throwIfAborted();
          if (deadline.aborted || response.status === 504 || response.status === 524
            || message === "The model did not return a valid response in time.") throw qwenTimeout();
          if (unavailableStatuses.includes(response.status)) throw new QwenUnavailable(`http_${response.status}`);
          throw new AiAccountError("AI_QWEN_REJECTED", "Qwen4 từ chối yêu cầu. Hãy báo lỗi nếu sự cố lặp lại.", 422);
        }
        const result = await response.json().catch(() => {
          signal.throwIfAborted();
          if (deadline.aborted) throw qwenTimeout();
          throw invalidOutput();
        });
        const choice = result?.choices?.[0];
        const content = typeof choice?.message?.content === "string"
          ? stripThinking(choice.message.content.trim()).trim() : "";
        if (choice?.finish_reason !== "stop" || choice?.message?.tool_calls?.length || !content) throw invalidOutput();
        return content;
      }
    },
    async prefer<T>(preferred: () => Promise<T>, fallback: () => Promise<T>) {
      const startedAt = performance.now();
      try {
        const result = await preferred();
        signal.throwIfAborted();
        console.info("[qwen-summary]", { requestId, mode, event: "success", durationMs: performance.now() - startedAt });
        return result;
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof QwenUnavailable)) throw error;
        console.info("[qwen-summary]", { requestId, mode, event: "fallback", reason: error.message, durationMs: performance.now() - startedAt });
        try {
          return await fallback();
        } catch (fallbackError) {
          if (mode === "segment" && fallbackError instanceof AiAccountError && fallbackError.code === "AI_DAILY_LIMIT") {
            throw new AiAccountError("AI_QWEN_OFFLINE_GEMINI_LIMIT", "VPS chưa kết nối được và Gemini dự phòng đã hết hạn mức ngày.", 429);
          }
          throw fallbackError;
        }
      }
    },
  };
}

export type PreferredSummary = ReturnType<typeof qwenSummary>;

export async function qwenInsight(provider: PreferredSummary, task: ModelTask, fallback: () => Promise<string>) {
  return provider.prefer(async () => {
    const result = stripCjk(await provider.generate(task)).trim();
    if (!result || result.length > 2200 || /https?:\/\//iu.test(result)) throw invalidOutput();
    return result;
  }, fallback);
}
