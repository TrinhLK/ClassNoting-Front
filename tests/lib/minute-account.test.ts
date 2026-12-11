import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { memoryFirestore } from "@/tests/helpers/admin-firestore";

const state = vi.hoisted(() => ({ db: null as any, store: new Map<string, any>() }));
vi.mock("@/app/lib/firebase-admin", () => ({ getAdminDb: () => state.db }));

import { adjustMinuteAccount, createMinuteOrder, getMinuteBalance, requirePremiumMinutes, updateRecordingAllowance } from "@/app/lib/minute-account";

const startedAt = new Date("2026-12-10T02:00:00Z");
const session = { sessionId: "live-test", leaseId: "4530ec80-cd56-4919-966e-55c9bad221ec", language: "vi" };
const change = (action: string) => updateRecordingAllowance("alice", { ...session, action });

beforeEach(() => {
  state.store.clear();
  state.db = memoryFirestore(state.store);
  vi.useFakeTimers();
  vi.setSystemTime(startedAt);
  vi.stubEnv("MOMO_PAYMENT_PHONE", "0900000000");
  vi.stubEnv("MOMO_PAYMENT_NAME", "Test recipient");
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

it("grants 600 trial minutes and admits only one recorder, even in another tab of the same meeting", async () => {
  expect(await getMinuteBalance("alice")).toMatchObject({ freeMs: 36_000_000, paidMs: 0, canUsePremium: true });
  const results = await Promise.allSettled([change("start"), updateRecordingAllowance("alice", {
    ...session, action: "start", leaseId: "afed1792-264e-4b78-b0ae-d725dd11bc8a",
  })]);
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(results[1]).toMatchObject({ status: "rejected", reason: { code: "RECORDING_IN_PROGRESS" } });
  expect(state.store.get("live_sessions/live-test")).toMatchObject({ hostId: "alice", metered: true });
});

it("charges once across heartbeats and pause, and stops charging when paused", async () => {
  const initial = await change("start");
  vi.setSystemTime(+startedAt + 25_000);
  expect(await change("heartbeat")).toMatchObject({ stopAt: initial.stopAt, usedMs: 25_000 });
  vi.setSystemTime(+startedAt + 39_500);
  expect(await change("stop")).toMatchObject({ freeMs: 36_000_000 - 39_500, leaseUntil: null });
  vi.setSystemTime(+startedAt + 140_000);
  await change("stop");
  expect(await getMinuteBalance("alice")).toMatchObject({ usedMs: 39_500 });
});

it("caps a recording at its last millisecond and denies another recording after exhaustion", async () => {
  state.store.set("server_minute_accounts/alice", { freeMs: 15_000, paidMs: 8000 });
  expect(await change("start")).toMatchObject({ stopAt: +startedAt + 23_000, leaseUntil: +startedAt + 23_000 });
  vi.setSystemTime(+startedAt + 30_000);
  expect(await change("heartbeat")).toMatchObject({ freeMs: 0, paidMs: 0, usedMs: 23_000, leaseUntil: null });
  await expect(change("start")).rejects.toMatchObject({ code: "RECORDING_MINUTES_EXHAUSTED" });
});

it("settles at the last authorized heartbeat when a recorder disappears", async () => {
  await change("start");
  vi.setSystemTime(+startedAt + 200_000);
  expect(await change("heartbeat")).toMatchObject({ leaseUntil: null, usedMs: 90_000 });
  expect(await change("start")).toMatchObject({ usedMs: 90_000, freeMs: 36_000_000 - 90_000 });
});

it.each([[600_000, 0], [0, 600_000], [350_000, 250_000]])(
  "allows the features at exactly ten total minutes (%i free ms + %i purchased ms)",
  async (freeMs, paidMs) => {
    state.store.set("server_minute_accounts/alice", { freeMs, paidMs });
    await expect(requirePremiumMinutes("alice")).resolves.toBeUndefined();
  },
);

it("locks the features only below ten total minutes, leaving recording available", async () => {
  state.store.set("server_minute_accounts/alice", { freeMs: 350_000, paidMs: 249_999 });
  await expect(requirePremiumMinutes("alice")).rejects.toMatchObject({ status: 402 });
  await expect(change("start")).resolves.toMatchObject({ canUsePremium: false, stopAt: +startedAt + 599_999 });
});

it("uses the remaining balance while recording and preserves old unlimited grants", async () => {
  state.store.set("server_minute_accounts/alice", { freeMs: 620_000, paidMs: 0 });
  expect(await change("start")).toMatchObject({ canUsePremium: true });
  vi.setSystemTime(+startedAt + 20_000);
  expect(await change("heartbeat")).toMatchObject({ freeMs: 600_000, canUsePremium: true });
  vi.setSystemTime(+startedAt + 20_001);
  expect(await getMinuteBalance("alice")).toMatchObject({ freeMs: 599_999, canUsePremium: false });
  state.store.set("server_minute_accounts/bob", { freeMs: 0, paidMs: 0 });
  state.store.set("server_ai_policies/bob", { unlimited: true });
  // This account has no explicit minute policy and inherits the old unlimited grant.
  expect(await getMinuteBalance("bob")).toMatchObject({ unlimited: true, canUsePremium: true });
});

it("only credits an approved MoMo order and does not reuse a receipt", async () => {
  const inputs = await Promise.all([createMinuteOrder("alice"), createMinuteOrder("alice")]);
  expect(inputs[0].reference).toBe(inputs[1].reference);
  expect((await getMinuteBalance("alice")).paidMs).toBe(0);
  const data = { action: "approve", reference: inputs[0].reference, transactionId: "test-1234" };
  await Promise.all([adjustMinuteAccount("admin", "alice", data), adjustMinuteAccount("admin", "alice", data)]);
  expect(await getMinuteBalance("alice")).toMatchObject({ paidMs: 36_000_000, canUsePremium: true });
  const bob = await createMinuteOrder("bob");
  await expect(adjustMinuteAccount("admin", "bob", { ...data, reference: bob.reference })).rejects.toMatchObject({ status: 409 });
});

it("only starts a Google Meet recording for the owner's active extension session", async () => {
  const start = { ...session, sessionId: "ext_m1", extensionSessionId: "m1", action: "start" };
  state.store.set("ext_sessions/m1", { ownerUid: "bob", status: "live" });
  await expect(updateRecordingAllowance("alice", start)).rejects.toMatchObject({ status: 404 });
  await expect(updateRecordingAllowance("bob", start)).resolves.toMatchObject({ freeMs: 36_000_000 });
});

it("does not apply a manual grant twice after a lost response", async () => {
  const grant = { action: "grant", packs: 2, operationId: crypto.randomUUID() };
  await Promise.all([adjustMinuteAccount("admin", "alice", grant), adjustMinuteAccount("admin", "alice", grant)]);
  expect((await getMinuteBalance("alice")).paidMs).toBe(72_000_000);
  await expect(adjustMinuteAccount("admin", "alice", { ...grant, packs: 3 })).rejects.toMatchObject({ status: 409 });
});
