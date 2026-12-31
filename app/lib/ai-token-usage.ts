import { FieldValue } from "@ljoukov/firebase-admin-cloudflare/firestore";
import { getAdminDb } from "./firebase-admin";
import type { TokenUsage } from "./minute-plan";

// Server-only collection, like the other server_* ledgers. It holds counts, never meeting content.
const usageRef = (uid: string) => getAdminDb().collection("server_ai_tokens").doc(uid);
const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;

/** Adds up the tokens the AI providers report while one request runs. */
export function tokenMeter() {
  const used: TokenUsage = { inputTokens: 0, outputTokens: 0 };
  return {
    used,
    /** `total` covers thinking tokens that a provider leaves out of its output count. */
    add(input: unknown, output: unknown, total?: unknown) {
      const inputTokens = count(input);
      used.inputTokens += inputTokens;
      used.outputTokens += Math.max(count(output), count(total) - inputTokens);
    },
  };
}
export type TokenMeter = ReturnType<typeof tokenMeter>;

const SAVE_TIMEOUT_MS = 3_000;

/** Never throws and never waits long: a failed count must not cost the user their AI result. */
export async function saveTokenUsage(uid: string, { inputTokens, outputTokens }: TokenUsage) {
  if (!inputTokens && !outputTokens) return;
  try {
    // This Firestore client applies increments to top-level fields only.
    const saving = usageRef(uid).set({
      inputTokens: FieldValue.increment(inputTokens),
      outputTokens: FieldValue.increment(outputTokens),
      updatedAt: Date.now(),
    } as Record<string, unknown>, { merge: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), SAVE_TIMEOUT_MS);
    });
    await Promise.race([saving, timeout]).finally(() => clearTimeout(timer));
  } catch {
    console.warn("[ai-tokens]", { event: "save_failed" });
  }
}

export async function getTokenUsage(uid: string): Promise<TokenUsage> {
  const data = (await usageRef(uid).get()).data();
  return { inputTokens: count(data?.inputTokens), outputTokens: count(data?.outputTokens) };
}
