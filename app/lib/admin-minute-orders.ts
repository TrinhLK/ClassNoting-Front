import { getAdminAuth, getAdminDb } from "./firebase-admin";
import { SYSTEM_ADMIN_UID } from "./admin-identity";
import { adjustMinuteAccount, MinuteAccountError } from "./minute-account";
import { MINUTE_APPROVAL_BATCH_SIZE, MINUTE_ORDER_REFERENCE, MOMO_TRANSACTION_ID, type AdminMinuteOrder, type MinuteOrder } from "./minute-plan";

const HISTORY_PAGE_SIZE = 25;
type OrderRow = Omit<AdminMinuteOrder, "email" | "displayName" | "disabled">;
type Approval = { uid: string; reference: string; transactionId: string };

async function accountsFor(uids: string[]) {
  const ids = [...new Set(uids)];
  const users = new Map<string, { email?: string; displayName?: string; disabled: boolean }>();
  for (let at = 0; at < ids.length; at += 100) {
    const result = await getAdminAuth().getUsers(ids.slice(at, at + 100).map(uid => ({ uid })));
    for (const user of result.users) users.set(user.uid, user);
  }
  return users;
}

export async function listMinuteOrders(approved: boolean, cursor?: string) {
  const db = getAdminDb();
  let rows: OrderRow[];
  let nextCursor: string | null = null;
  if (approved) {
    const receipts = db.collection("server_momo_receipts");
    let query = receipts.orderBy("confirmedAt", "desc").limit(HISTORY_PAGE_SIZE + 1);
    if (cursor) {
      const after = await receipts.doc(cursor).get();
      if (!after.exists) throw new MinuteAccountError("INVALID_CURSOR", "Trang đối soát không còn tồn tại.", 400);
      query = query.startAfter(after);
    }
    const page = (await query.get()).docs;
    const visible = page.slice(0, HISTORY_PAGE_SIZE);
    if (page.length > HISTORY_PAGE_SIZE) nextCursor = visible.at(-1)!.id;
    rows = visible.map(doc => {
      const result = doc.data();
      return { uid: result.uid, reference: result.reference, date: result.confirmedAt, transactionId: doc.id };
    });
  } else {
    const snapshot = await db.collection("server_minute_orders").select("reference", "createdAt", "paidAt", "reportedAt", "reportedTransactionId", "provider").get();
    rows = snapshot.docs.flatMap(doc => {
      const order = doc.data() as MinuteOrder;
      return order.paidAt || order.provider ? [] : [{ uid: doc.id, reference: order.reference,
        date: order.reportedAt ?? order.createdAt, transactionId: order.reportedTransactionId }];
    }).sort((a, b) => Number(!!b.transactionId) - Number(!!a.transactionId) || b.date - a.date);
  }
  const users = await accountsFor(rows.map(row => row.uid));
  return {
    orders: rows.map((row): AdminMinuteOrder => {
      const user = users.get(row.uid);
      return { ...row, email: user?.email ?? "", displayName: user?.displayName ?? "",
        disabled: !user || user.disabled || row.uid === SYSTEM_ADMIN_UID };
    }),
    nextCursor,
  };
}

export async function approveMinuteOrders(adminUid: string, value: unknown) {
  const body = value as { reconciled?: unknown; orders?: unknown } | null;
  if (body?.reconciled !== true || !Array.isArray(body.orders) || !body.orders.length || body.orders.length > MINUTE_APPROVAL_BATCH_SIZE) {
    throw new MinuteAccountError("INVALID_BATCH", "Hãy xác nhận đối soát và chọn từ 1 đến 5 đơn mỗi yêu cầu.");
  }
  const entries: Approval[] = body.orders.map(entry => {
    const { uid, reference, transactionId } = (entry ?? {}) as Partial<Approval>;
    const id = typeof transactionId === "string" ? transactionId.trim().toUpperCase() : "";
    if (typeof uid !== "string" || !/^[\w-]{1,128}$/.test(uid) || typeof reference !== "string"
      || !MINUTE_ORDER_REFERENCE.test(reference) || !MOMO_TRANSACTION_ID.test(id)) {
      throw new MinuteAccountError("INVALID_PAYMENT", "Đơn hoặc mã giao dịch không hợp lệ.");
    }
    return { uid, reference, transactionId: id };
  });
  if (new Set(entries.map(entry => entry.transactionId)).size !== entries.length
    || new Set(entries.map(entry => entry.uid)).size !== entries.length) {
    throw new MinuteAccountError("DUPLICATE_PAYMENT", "Các đơn trong nhóm phải có tài khoản và mã giao dịch riêng.");
  }
  const users = await accountsFor(entries.map(entry => entry.uid));
  return Promise.all(entries.map(async entry => {
    try {
      const user = users.get(entry.uid);
      if (!user || user.disabled) throw new MinuteAccountError("ACCOUNT_DISABLED", "Tài khoản không còn hoạt động.", 409);
      await adjustMinuteAccount(adminUid, entry.uid, { action: "approve", ...entry });
      return { uid: entry.uid, reference: entry.reference, ok: true };
    } catch (error) {
      return { uid: entry.uid, reference: entry.reference, ok: false,
        error: error instanceof MinuteAccountError ? error.message : "Chưa xác nhận được. Hãy thử lại." };
    }
  }));
}
