import { createHash } from "node:crypto";
import { getAdminDb } from "./firebase-admin";
import { AiAccountError } from "./ai-account";

const MEETING_DAILY_UNITS = 2_000_000;
const GEMINI_RESUMMARY_LIMIT = 2;
export const SUMMARY_JOB_MS = 50 * 60_000;
const digest = (input: string) => createHash("sha256").update(input).digest("hex");
function limit(value: string | undefined, fallback: number) {
  const number = Number(value);
  return value && Number.isSafeInteger(number) && number >= 0 ? number : fallback;
}

export async function reserveModelCall(uid: string, personal: boolean, bytes: number, outputTokens: number,
  room?: string, provider: "gemini" | "qwen" = "gemini", resummaryScope?: string) {
  if (provider === "gemini" && !personal && process.env.GEMINI_SYSTEM_DISABLED === "1") {
    throw new AiAccountError("AI_SYSTEM_PAUSED", "AI dùng chung đang tạm dừng. Anh có thể dùng key Gemini riêng.", 503);
  }
  // A conservative reservation in token-equivalent units. Failed or uncertain calls keep the reservation.
  const units = bytes + outputTokens + 2048;
  const now = Date.now();
  const minute = Math.floor(now / 60_000);
  const day = Math.floor(now / 86_400_000);
  const db = getAdminDb();
  const counters = db.collection("server_ai_execution");
  const resummaryRef = provider === "gemini" && resummaryScope
    ? counters.doc(`gemini-resummary-${digest(JSON.stringify([uid, resummaryScope]))}`) : undefined;
  const prefix = provider === "qwen" ? "qwen-" : "";
  const dailyAccount = limit(process.env.GEMINI_ACCOUNT_DAILY_UNITS, 1_500_000);
  const entries = [
    { ref: counters.doc(`${prefix}user-${digest(uid)}`), perMinute: 12, daily: dailyAccount },
    ...(!personal ? [{ ref: counters.doc(`${prefix}shared-project`), perMinute: 60,
      daily: limit(process.env.GEMINI_SYSTEM_DAILY_UNITS, 12_000_000) }] : []),
    ...(room ? [{ ref: counters.doc(`${prefix}room-${digest(JSON.stringify([uid, room]))}`), perMinute: 5, daily: MEETING_DAILY_UNITS }] : []),
  ];
  await db.runTransaction(async tx => {
    const [resummary, ...snapshots] = await Promise.all([
      resummaryRef ? tx.get(resummaryRef) : undefined,
      ...entries.map(entry => tx.get(entry.ref)),
    ]);
    const usedResummaries = Number(resummary?.data()?.used) || 0;
    if (resummaryRef && usedResummaries >= GEMINI_RESUMMARY_LIMIT) {
      throw new AiAccountError("AI_GEMINI_RESUMMARY_LIMIT", "Cuộc họp đã dùng đủ 2 lượt tóm tắt lại bằng Gemini.", 429);
    }
    const updates = entries.map((entry, index) => {
      const data = snapshots[index].data();
      const calls = data?.minute === minute ? Number(data.calls) || 0 : 0;
      const used = data?.day === day ? Number(data.units) || 0 : 0;
      if (provider === "gemini" && used + units > entry.daily) {
        throw new AiAccountError("AI_DAILY_LIMIT", "Đã đạt hạn mức AI trong ngày.", 429, (day + 1) * 86_400_000);
      }
      if (calls >= entry.perMinute) {
        throw new AiAccountError("AI_USAGE_LIMIT", "Đã đạt giới hạn số lượt gọi AI trong phút này.", 429, (minute + 1) * 60_000);
      }
      return { minute, day, calls: calls + 1, units: used + units };
    });
    entries.forEach((entry, index) => tx.set(entry.ref, updates[index]));
    if (resummaryRef) tx.set(resummaryRef, { used: usedResummaries + 1, updatedAt: now });
  });
}

export async function acquireSummary(uid: string, scope: string, fingerprint: string, operationId: string) {
  const db = getAdminDb();
  const ref = db.collection("server_ai_execution").doc(`summary-${digest(JSON.stringify([uid, scope]))}`);
  const lease = crypto.randomUUID();
  const now = Date.now();
  await db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data();
    if (current && current.expiresAt > now && (current.running || current.fingerprint === fingerprint)) {
      throw new AiAccountError("AI_MEETING_BUSY", current.running
        ? "Cuộc họp đang được tóm tắt." : "Yêu cầu này vừa hoàn tất. Hãy mở lại biên bản để xem kết quả.", 409);
    }
    tx.set(ref, { lease, fingerprint, operationId, running: true, expiresAt: now + SUMMARY_JOB_MS + 60_000 });
  });
  return async (completed: boolean) => {
    await db.runTransaction(async tx => {
      const current = (await tx.get(ref)).data();
      if (current?.lease !== lease) return;
      tx.set(ref, { fingerprint, running: false, expiresAt: completed ? Date.now() + 60_000 : 0 });
    });
  };
}

export const aiFingerprint = digest;
