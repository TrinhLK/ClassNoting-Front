import type { User } from "firebase/auth";
import { isSystemAdminIdentity } from "./admin-identity";
import type { MinuteBalance } from "./minute-plan";

export type AdminAccount = {
  uid: string; email: string; displayName: string; disabled: boolean; emailVerified: boolean; isAdmin: boolean;
  createdAt: number | null; lastSignInAt: number | null; lastSeenAt: number | null; hasPersonalKey: boolean;
  minutes: MinuteBalance; historicalRecordingMs?: number; pendingReference: string | null;
};
export type AdminAccountsResult = { accounts: AdminAccount[]; nextCursor: string | null; generatedAt: number };

// The first page of the admin list, kept so the page can paint before the network answers.
// sessionStorage, not localStorage: the list holds other people's emails and must go with the tab.
const PREFIX = "eznoting:admin-accounts:v1:";
const MAX_AGE_MS = 12 * 60 * 60 * 1000;
const PREFETCH_FRESH_MS = 60_000;

type Stored = { at: number; data: AdminAccountsResult };
let memory: (Stored & { uid: string }) | undefined;
let inFlight: { uid: string; promise: Promise<AdminAccountsResult> } | undefined;
// Raised by every local change, so a response requested earlier cannot overwrite it.
let generation = 0;

function storage() {
  try { return typeof window === "undefined" ? undefined : window.sessionStorage; } catch { return undefined; }
}

function readStored(uid: string): Stored | undefined {
  if (memory?.uid !== uid) {
    try {
      const stored = JSON.parse(storage()?.getItem(PREFIX + uid) ?? "null") as Stored | null;
      memory = stored && Array.isArray(stored.data?.accounts) ? { ...stored, uid } : undefined;
    } catch { memory = undefined; }
  }
  return memory && Date.now() - memory.at <= MAX_AGE_MS ? memory : undefined;
}

function store(uid: string, data: AdminAccountsResult, at = Date.now()) {
  memory = { uid, at, data };
  try { storage()?.setItem(PREFIX + uid, JSON.stringify({ at, data } satisfies Stored)); } catch { /* Memory copy still works. */ }
}

export const readAdminAccounts = (uid: string) => readStored(uid)?.data;

/** Reads the first page; callers that overlap share one request, unless one needs data newer than now. */
export function fetchAdminAccounts(user: User, { fresh = false } = {}): Promise<AdminAccountsResult> {
  if (fresh) { generation += 1; inFlight = undefined; }
  if (inFlight?.uid === user.uid) return inFlight.promise;
  const started = generation;
  const promise = (async () => {
    const response = await fetch("/api/admin/accounts", {
      cache: "no-store", headers: { Authorization: `Bearer ${await user.getIdToken()}` },
    });
    const body = await response.json();
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) clearAdminAccounts();
      throw new Error(body.error || "Không xử lý được yêu cầu quản trị.");
    }
    if (started === generation) store(user.uid, body);
    return body as AdminAccountsResult;
  })();
  const entry = { uid: user.uid, promise };
  inFlight = entry;
  const done = () => { if (inFlight === entry) inFlight = undefined; };
  promise.then(done, done);
  return promise;
}

/** Called while the administrator is elsewhere in the app, so opening the page needs no wait. */
export function prefetchAdminAccounts(user: User | null) {
  if (!user || !isSystemAdminIdentity(user)) return;
  const stored = readStored(user.uid);
  if (stored && Date.now() - stored.at < PREFETCH_FRESH_MS) return;
  // The page itself reports errors; a failed prefetch only means it loads normally.
  fetchAdminAccounts(user).catch(() => {});
}

export function updateStoredAdminAccount(uid: string, update: (account: AdminAccount) => AdminAccount) {
  generation += 1;
  inFlight = undefined;
  const stored = readStored(uid);
  if (stored) store(uid, { ...stored.data, accounts: stored.data.accounts.map(update) }, stored.at);
}

export function clearAdminAccounts() {
  generation += 1;
  memory = undefined;
  inFlight = undefined;
  const session = storage();
  if (!session) return;
  try {
    for (let i = session.length - 1; i >= 0; i--) {
      const key = session.key(i);
      if (key?.startsWith(PREFIX)) session.removeItem(key);
    }
  } catch { /* Nothing else to clear. */ }
}
