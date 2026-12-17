import { beforeEach, expect, it, vi } from "vitest";
import { memoryFirestore } from "@/tests/helpers/admin-firestore";
import { GET, POST as approve } from "@/app/api/admin/minute-orders/route";
import { POST as report } from "@/app/api/minutes/report/route";
import { getMinuteBalance } from "@/app/lib/minute-account";

const state = vi.hoisted(() => ({ store: new Map<string, unknown>(), db: {} }));
vi.mock("@/app/lib/firebase-admin", () => ({
  getAdminDb: () => state.db,
  getAdminAuth: () => ({ getUsers: async (users: { uid: string }[]) => ({
    users: users.map(({ uid }) => ({ uid, email: `${uid}@example.test`, disabled: uid === "disabled" })),
  }) }),
}));
vi.mock("@/app/lib/admin-auth", async () => {
  const { NextResponse } = await import("next/server");
  return { verifySystemAdmin: (req: Request) => req.headers.get("authorization") === "admin"
    ? { uid: "admin" } : NextResponse.json({}, { status: 403 }) };
});
vi.mock("@/app/lib/extension-auth", () => ({
  verifyExtensionAuth: (req: Request) => ({ uid: req.headers.get("authorization") }),
}));
vi.mock("@/app/lib/rate-limit", () => ({ checkRateLimit: () => ({ allowed: true }) }));

const order = (uid: string, n: string) => ({
  uid, reference: `EZN00000000000${n}`, transactionId: `MOMO0000${n}`,
});
const req = (uid: string, body?: unknown) => new Request("https://noting.io.vn/test", {
  method: body ? "POST" : "GET", headers: { authorization: uid },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const alice = order("alice", "1");
const bob = order("bob", "2");
const disabled = order("disabled", "3");

beforeEach(() => {
  state.store.clear();
  state.db = memoryFirestore(state.store);
  for (const entry of [alice, bob, disabled]) {
    state.store.set(`server_minute_orders/${entry.uid}`, { reference: entry.reference, createdAt: 5 });
  }
});

it("records a report for the authenticated buyer without crediting minutes", async () => {
  expect((await report(req("bob", alice))).status).toBe(409);
  expect((await report(req("alice", { ...alice, uid: "bob" }))).status).toBe(200);
  expect(await getMinuteBalance("alice")).toMatchObject({ paidMs: 0 });
  expect((await GET(req("alice"))).status).toBe(403);
  const result = await (await GET(req("admin"))).json();
  expect(result.orders[0]).toMatchObject({ uid: "alice", email: "alice@example.test", transactionId: alice.transactionId });
  expect(result.orders.find((entry: { uid: string }) => entry.uid === "bob").transactionId).toBeUndefined();
});

it("approves multiple confirmed orders, reports per-order failures and credits each receipt once", async () => {
  expect((await approve(req("admin", { orders: [alice] }))).status).toBe(400);
  expect((await approve(req("alice", { reconciled: true, orders: [alice] }))).status).toBe(403);
  const batch = req("admin", { reconciled: true, orders: [alice, bob, disabled] });
  const response = await (await approve(batch)).json();
  expect(response.results.map((result: { ok: boolean }) => result.ok)).toEqual([true, true, false]);
  expect(await getMinuteBalance("alice")).toMatchObject({ paidMs: 36_000_000 });
  expect(await getMinuteBalance("bob")).toMatchObject({ paidMs: 36_000_000 });
  const retry = await (await approve(req("admin", { reconciled: true, orders: [alice, bob] }))).json();
  expect(retry.results.every((result: { ok: boolean }) => result.ok)).toBe(true);
  expect(await getMinuteBalance("alice")).toMatchObject({ paidMs: 36_000_000 });
  expect((await (await GET(req("admin"))).json()).orders.map((entry: { uid: string }) => entry.uid)).toEqual(["disabled"]);
});

it("rejects duplicate transaction IDs before processing any order", async () => {
  const r = await approve(req("admin", { reconciled: true, orders: [alice, { ...bob, transactionId: alice.transactionId }] }));
  expect(r.status).toBe(400);
  expect(await getMinuteBalance("alice")).toMatchObject({ paidMs: 0 });
});
