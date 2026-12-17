import { getAdminDb } from "./firebase-admin";
import { SYSTEM_ADMIN_UID } from "./admin-identity";
import { FREE_RECORDING_MINUTES, MINUTE_PACK, MINUTE_ORDER_REFERENCE, MOMO_TRANSACTION_ID, PREMIUM_MINIMUM_MS, PREMIUM_REQUIRED } from "./minute-plan";
import type { MinuteBalance, MinuteOrder, RecordingAllowance } from "./minute-plan";

const LEASE_MS = 90_000;
const MAX_PACKS = 1000;
const idPattern = /^[\w-]{1,160}$/;
const validLease = /^[0-9a-f-]{36}$/i;

type ActiveRecording = { sessionId: string; leaseId: string; since: number; until: number; unlimited: boolean };
type Account = { freeMs: number; paidMs: number; usedMs: number; unlimited: boolean; active: ActiveRecording | null };
export type { MinuteOrder } from "./minute-plan";
export class MinuteAccountError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); }
}

const refs = (uid: string) => {
  const db = getAdminDb();
  return {
    db,
    account: db.collection("server_minute_accounts").doc(uid),
    legacy: db.collection("server_ai_policies").doc(uid),
    order: db.collection("server_minute_orders").doc(uid),
  };
};

function asAccount(data?: Partial<Account>, legacyUnlimited = false): Account {
  return {
    freeMs: data?.freeMs ?? FREE_RECORDING_MINUTES * 60_000,
    paidMs: data?.paidMs ?? 0,
    usedMs: data?.usedMs ?? 0,
    unlimited: data?.unlimited ?? legacyUnlimited,
    active: data?.active ?? null,
  };
}

// Charge elapsed wall time once, capped by the last authorized lease.
function settle(account: Account, now: number): Account {
  const active = account.active;
  if (!active) return account;
  const until = Math.min(now, active.until);
  const elapsed = Math.max(0, until - active.since);
  const charged = active.unlimited ? 0 : Math.min(elapsed, account.freeMs + account.paidMs);
  // Spend promotional minutes before purchased minutes.
  const freeUsed = Math.min(account.freeMs, charged);
  return {
    ...account,
    freeMs: account.freeMs - freeUsed,
    paidMs: account.paidMs - (charged - freeUsed),
    usedMs: account.usedMs + elapsed,
    active: now < active.until ? { ...active, since: until } : null,
  };
}

function balance(uid: string, account: Account): MinuteBalance {
  const unlimited = uid === SYSTEM_ADMIN_UID || account.unlimited;
  return {
    freeMs: account.freeMs,
    paidMs: account.paidMs,
    usedMs: account.usedMs,
    unlimited,
    canUsePremium: unlimited || account.freeMs + account.paidMs >= PREMIUM_MINIMUM_MS,
  };
}

export function accountMinuteBalance(uid: string, data?: Partial<Account>, legacyUnlimited = false, now = Date.now()) {
  return balance(uid, settle(asAccount(data, legacyUnlimited), now));
}

export async function getMinuteBalance(uid: string) {
  const { account, legacy } = refs(uid);
  const [doc, old] = await Promise.all([account.get(), legacy.get()]);
  return accountMinuteBalance(uid, doc.data(), old.data()?.unlimited === true);
}

export async function requirePremiumMinutes(uid: string) {
  if (uid === SYSTEM_ADMIN_UID) return;
  if (!(await getMinuteBalance(uid)).canUsePremium) {
    throw new MinuteAccountError("PREMIUM_MINUTES_REQUIRED", PREMIUM_REQUIRED, 402);
  }
}

export async function updateRecordingAllowance(uid: string, value: unknown): Promise<RecordingAllowance> {
  const input = value as { action?: unknown; sessionId?: unknown; leaseId?: unknown; extensionSessionId?: unknown; title?: unknown; language?: unknown } | null;
  if (!input || !["start", "heartbeat", "stop"].includes(String(input.action))
    || typeof input.sessionId !== "string" || !idPattern.test(input.sessionId)
    || typeof input.leaseId !== "string" || !validLease.test(input.leaseId)) {
    throw new MinuteAccountError("INVALID_RECORDING", "Phiên ghi âm không hợp lệ.");
  }
  const { action, sessionId, leaseId } = input;
  const extensionId = input.extensionSessionId;
  if (sessionId.startsWith("ext_") ? extensionId !== sessionId.slice(4) : !sessionId.startsWith("live-") || !!extensionId) {
    throw new MinuteAccountError("INVALID_RECORDING", "Phiên ghi âm không hợp lệ.");
  }
  const { db, account, legacy } = refs(uid);
  const live = db.collection("live_sessions").doc(sessionId);
  // Resolve expected denials so the REST SDK commits the empty transaction and releases read locks.
  const result = await db.runTransaction(async tx => {
    const [doc, old] = await Promise.all([tx.get(account), tx.get(legacy)]);
    const now = Date.now();
    const state = settle(asAccount(doc.data(), old.data()?.unlimited === true), now);
    const current = balance(uid, state);
    const ownsLease = state.active?.sessionId === sessionId && state.active.leaseId === leaseId;
    const remainingMs = state.freeMs + state.paidMs;
    const stopAt = current.unlimited ? null : now + remainingMs;
    const exhausted = !current.unlimited && remainingMs <= 0;

    if (action === "start") {
      if (state.active && !ownsLease) {
        return new MinuteAccountError("RECORDING_IN_PROGRESS", "Tài khoản đang ghi âm ở một tab hoặc thiết bị khác.", 409);
      }
      if (exhausted) return new MinuteAccountError("RECORDING_MINUTES_EXHAUSTED", "Hết phút ghi âm. Hãy mua thêm phút để tiếp tục.", 402);
      const session = await tx.get(live);
      if (session.exists && (session.data()?.hostId !== uid || session.data()?.status === "ended")) {
        return new MinuteAccountError("RECORDING_CLOSED", "Phiên này đã kết thúc hoặc không thuộc tài khoản.", 409);
      }
      if (typeof extensionId === "string") {
        const extension = await tx.get(db.collection("ext_sessions").doc(extensionId));
        if (extension.data()?.ownerUid !== uid || extension.data()?.status !== "live") {
          return new MinuteAccountError("RECORDING_CLOSED", "Không tìm thấy phiên Google Meet đang hoạt động.", 404);
        }
      }
      if (!session.exists) {
        tx.set(live, { id: sessionId, hostId: uid,
          title: String(input.title || "Cuộc họp trực tiếp").slice(0, 200),
          language: input.language === "en" ? "en" : "vi",
          segments: [], summary: "", status: "live", startedAt: now, metered: true });
      }
    } else if (!ownsLease) {
      return { ...current, serverTime: now, stopAt, leaseUntil: null };
    }

    const leaseUntil = action === "stop" || exhausted ? null : Math.min(now + LEASE_MS, stopAt ?? Infinity);
    state.active = leaseUntil === null ? null : { sessionId, leaseId, since: now, until: leaseUntil, unlimited: current.unlimited };
    tx.set(account, state);
    return { ...current, serverTime: now, stopAt, leaseUntil };
  });
  if (result instanceof MinuteAccountError) throw result;
  return result;
}

export function momoRecipient() {
  const phone = process.env.MOMO_PAYMENT_PHONE?.trim();
  const name = process.env.MOMO_PAYMENT_NAME?.trim();
  return phone && /^0\d{9}$/.test(phone) && name ? { phone, name } : null;
}

export async function getMinuteOrder(uid: string): Promise<MinuteOrder | null> {
  return (await refs(uid).order.get()).data() as MinuteOrder | undefined ?? null;
}

export async function createMinuteOrder(uid: string) {
  if (!momoRecipient()) throw new MinuteAccountError("MOMO_NOT_CONFIGURED", "Thanh toán MoMo đang được thiết lập.", 503);
  const { db, order } = refs(uid);
  return db.runTransaction(async tx => {
    const existing = (await tx.get(order)).data() as MinuteOrder | undefined;
    if (existing && !existing.paidAt) return existing;
    const next: MinuteOrder = {
      reference: `EZN${crypto.randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`,
      createdAt: Date.now(),
    };
    tx.set(order, next);
    return next;
  });
}

export async function reportMinutePayment(uid: string, value: unknown) {
  const input = value as { reference?: unknown; transactionId?: unknown } | null;
  const reference = typeof input?.reference === "string" ? input.reference.trim().toUpperCase() : "";
  const transactionId = typeof input?.transactionId === "string" ? input.transactionId.trim().toUpperCase() : "";
  if (!MINUTE_ORDER_REFERENCE.test(reference) || !MOMO_TRANSACTION_ID.test(transactionId)) {
    throw new MinuteAccountError("INVALID_PAYMENT_REPORT", "Mã đơn hoặc mã giao dịch MoMo không hợp lệ.");
  }
  const { db, order } = refs(uid);
  const receipt = db.collection("server_momo_receipts").doc(transactionId);
  const result = await db.runTransaction(async tx => {
    const [orderDoc, receiptDoc] = await Promise.all([tx.get(order), tx.get(receipt)]);
    const pending = orderDoc.data() as MinuteOrder | undefined;
    if (!pending || pending.reference !== reference || pending.paidAt || receiptDoc.exists) {
      return new MinuteAccountError("PAYMENT_ALREADY_HANDLED", "Đơn đã được xử lý hoặc mã giao dịch đã được sử dụng.", 409);
    }
    if (pending.reportedTransactionId === transactionId) return pending;
    const reported = { ...pending, reportedAt: Date.now(), reportedTransactionId: transactionId };
    tx.set(order, reported);
    return reported;
  });
  if (result instanceof MinuteAccountError) throw result;
  return result;
}

export async function adjustMinuteAccount(adminUid: string, uid: string, value: unknown) {
  if (uid === SYSTEM_ADMIN_UID) throw new MinuteAccountError("ADMIN_UNLIMITED", "Tài khoản quản trị luôn không giới hạn.");
  const input = value as { action?: string; packs?: number; unlimited?: boolean; reference?: string; transactionId?: string; operationId?: string } | null;
  if (!input || !["grant", "unlimited", "approve"].includes(input.action || "")) {
    throw new MinuteAccountError("INVALID_ACTION", "Thao tác không hợp lệ.");
  }
  const { action, packs, unlimited, reference, operationId } = input;
  const transactionId = typeof input.transactionId === "string" ? input.transactionId.trim().toUpperCase() : undefined;
  if (action === "grant" && (!Number.isSafeInteger(packs) || packs! < 1 || packs! > MAX_PACKS || typeof operationId !== "string" || !validLease.test(operationId))
    || action === "unlimited" && typeof unlimited !== "boolean"
    || action === "approve" && (!MINUTE_ORDER_REFERENCE.test(reference || "") || !MOMO_TRANSACTION_ID.test(transactionId || ""))) {
    throw new MinuteAccountError("INVALID_ADJUSTMENT", "Gói hoặc mã đối soát không hợp lệ.");
  }

  const { db, account, legacy, order } = refs(uid);
  const receipt = action === "approve" ? db.collection("server_momo_receipts").doc(transactionId!) : null;
  const audit = db.collection("server_admin_audit").doc(action === "grant" ? `minute-${adminUid}-${operationId}` : crypto.randomUUID());
  // Resolve expected denials so the REST SDK commits the empty transaction and releases read locks.
  const result = await db.runTransaction(async tx => {
    const [doc, old] = await Promise.all([tx.get(account), tx.get(legacy)]);
    const now = Date.now();
    const state = settle(asAccount(doc.data(), old.data()?.unlimited === true), now);
    const previous = balance(uid, state);
    if (action === "grant") {
      const prior = (await tx.get(audit)).data();
      if (prior && (prior.targetUid !== uid || prior.packs !== packs)) {
        return new MinuteAccountError("GRANT_CONFLICT", "Mã thao tác đã được dùng.", 409);
      }
      if (prior) return previous;
    }
    if (receipt) {
      const [orderDoc, receiptDoc] = await Promise.all([tx.get(order), tx.get(receipt)]);
      const pending = orderDoc.data() as MinuteOrder | undefined;
      if (receiptDoc.exists && receiptDoc.data()?.uid === uid && receiptDoc.data()?.reference === reference) return previous;
      if (receiptDoc.exists || !pending || pending.reference !== reference || pending.paidAt) {
        return new MinuteAccountError("PAYMENT_ALREADY_HANDLED", "Mã yêu cầu hoặc giao dịch đã được xử lý hoặc không khớp.", 409);
      }
      tx.set(receipt, { uid, reference, confirmedAt: now, priceVnd: MINUTE_PACK.priceVnd });
      tx.set(order, { ...pending, paidAt: now });
    }
    if (action === "unlimited") {
      state.unlimited = unlimited!;
      if (state.active) {
        state.active.unlimited = state.unlimited;
        if (!state.unlimited) state.active.until = Math.min(state.active.until, now + state.freeMs + state.paidMs);
      }
    }
    else state.paidMs += (action === "approve" ? 1 : packs!) * MINUTE_PACK.minutes * 60_000;
    tx.set(account, state);
    const next = balance(uid, state);
    tx.set(audit, { adminUid, targetUid: uid, action: `minutes_${action}`, previous, next, packs: action === "grant" ? packs : null, reference: reference ?? null, createdAt: now });
    return next;
  });
  if (result instanceof MinuteAccountError) throw result;
  return result;
}
