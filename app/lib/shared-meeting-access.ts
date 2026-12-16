import { SYSTEM_ADMIN_UID } from "./admin-identity";
import { getAdminDb } from "./firebase-admin";
import type { PagedMeeting } from "./meeting-content";
import { getMinuteBalance } from "./minute-account";

export async function findSharedMeeting(token: string, fields: (keyof PagedMeeting)[] = []) {
  if (!token || token.length > 200) return null;
  const query = getAdminDb().collection("meetings").where("shareToken", "==", token).limit(1);
  const snapshot = await (fields.length ? query.select("userId", "isDeleted", ...fields) : query).get();
  const doc = snapshot.docs[0];
  const data = doc?.data() as PagedMeeting | undefined;
  return data && !data.isDeleted ? { ...data, id: doc.id } : null;
}

export async function canViewSharedMeeting(userId: string) {
  return userId === SYSTEM_ADMIN_UID || (await getMinuteBalance(userId)).canUsePremium;
}
