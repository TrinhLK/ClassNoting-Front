import { AiAccountError } from "./ai-account";
import { stripCjk, stripThinking } from "./text";
import type { ModelTask } from "./secure-summary";

const API_BASE = "https://llm.noting.io.vn/v1";
const MAX_BODY_BYTES = 10_000;
const encoder = new TextEncoder();

type Mode = "segment" | "full";
type Reserve = (bytes: number, outputTokens: number) => Promise<void>;

export class QwenError extends Error {
  constructor(readonly reason: string) { super(reason); }
}

export function qwenSummary(mode: Mode, requestId: string, signal: AbortSignal, reserve: Reserve) {
  if (process.env.QWEN_SUMMARIES_ENABLED !== "true") return;
  const clientId = process.env.QWEN_ACCESS_CLIENT_ID;
  const clientSecret = process.env.QWEN_ACCESS_CLIENT_SECRET;
  if (process.env.QWEN_API_BASE_URL?.replace(/\/$/, "") !== API_BASE || !clientId || !clientSecret) {
    console.info("[qwen-summary]", { requestId, mode, event: "fallback", reason: "configuration" });
    return;
  }

  const preferredSignal = AbortSignal.any([signal, AbortSignal.timeout(mode === "segment" ? 35_000 : 65_000)]);
  const maxTokens = mode === "segment" ? 300 : 1024;
  return {
    async generate(task: ModelTask) {
      preferredSignal.throwIfAborted();
      const body = JSON.stringify({
        model: "qwen4-35b-a3b",
        messages: [{ role: "system", content: task.system }, { role: "user", content: task.data }],
        max_tokens: maxTokens,
        temperature: 0.1,
        ...(task.responseFormat ? { response_format: { type: "json_object" } } : {}),
      });
      const bytes = encoder.encode(body).byteLength;
      if (bytes > MAX_BODY_BYTES) throw new QwenError("input_size");
      await reserve(bytes, maxTokens);
      preferredSignal.throwIfAborted();
      const response = await fetch(`${API_BASE}/chat/completions`, {
        method: "POST",
        signal: preferredSignal,
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "EzNoting-Qwen4/1.0",
          "CF-Access-Client-Id": clientId,
          "CF-Access-Client-Secret": clientSecret,
        },
        body,
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new QwenError(`http_${response.status}`);
      }
      const result = await response.json().catch(() => { throw new QwenError("invalid_output"); });
      const choice = result?.choices?.[0];
      const content = typeof choice?.message?.content === "string"
        ? stripThinking(choice.message.content.trim()).trim() : "";
      if (choice?.finish_reason !== "stop" || choice?.message?.tool_calls?.length || !content) {
        throw new QwenError("invalid_output");
      }
      return content;
    },
    async prefer<T>(preferred: () => Promise<T>, fallback: () => Promise<T>) {
      const startedAt = performance.now();
      try {
        const result = await preferred();
        preferredSignal.throwIfAborted();
        console.info("[qwen-summary]", { requestId, mode, event: "success", durationMs: performance.now() - startedAt });
        return result;
      } catch (error) {
        signal.throwIfAborted();
        const reason = preferredSignal.aborted ? "timeout" : error instanceof QwenError ? error.reason
          : error instanceof AiAccountError ? error.code : "request_failed";
        console.info("[qwen-summary]", { requestId, mode, event: "fallback", reason, durationMs: performance.now() - startedAt });
        return fallback();
      }
    },
  };
}

export type PreferredSummary = NonNullable<ReturnType<typeof qwenSummary>>;

export async function qwenInsight(provider: PreferredSummary, task: ModelTask, fallback: () => Promise<string>) {
  return provider.prefer(async () => {
    const result = stripCjk(await provider.generate(task)).trim();
    if (!result || result.length > 2200 || /https?:\/\//iu.test(result)) throw new QwenError("invalid_output");
    return result;
  }, fallback);
}
