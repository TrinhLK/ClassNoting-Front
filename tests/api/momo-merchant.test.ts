import { createHmac } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { memoryFirestore } from "@/tests/helpers/admin-firestore";
import { POST } from "@/app/api/payments/momo/ipn/route";
import { getMinuteBalance, getMinuteOrder, reportMinutePayment, reserveMomoCheckout } from "@/app/lib/minute-account";
import { momoGateway } from "@/app/lib/momo-gateway";
import { beginMomoCheckout, refreshMomoCheckout } from "@/app/lib/momo-checkout";

const state = vi.hoisted(() => ({ store: new Map<string, unknown>(), db: {} }));
vi.mock("@/app/lib/firebase-admin", () => ({ getAdminDb: () => state.db }));
const TEST_KEY = "local-test-key";
const TEST_SECRET = "local-test-secret";
const PARTNER = "MOMO_TEST_SHOP";

function signed(orderId: string, overrides: Record<string, unknown> = {}) {
  const event = {
    amount: 60_000, extraData: "", message: "Successful.", orderId, orderInfo: `EzNoting - 600 phut - ${orderId}`,
    orderType: "momo_wallet", partnerCode: PARTNER, payType: "webApp", requestId: orderId,
    responseTime: 1721720663942, resultCode: 0, transId: 4088878653, ...overrides,
  };
  const fields = Object.entries(event).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}`);
  const signature = createHmac("sha256", TEST_SECRET).update([`accessKey=${TEST_KEY}`, ...fields].join("&")).digest("hex");
  return { ...event, signature };
}

const ipn = (body: unknown) => POST(new Request("https://noting.io.vn/api/payments/momo/ipn", {
  method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" },
}));

beforeEach(() => {
  state.store.clear();
  state.db = memoryFirestore(state.store);
  vi.stubEnv("MOMO_MERCHANT_MODE", "production");
  vi.stubEnv("MOMO_MERCHANT_ORIGIN", "https://noting.io.vn");
  vi.stubEnv("MOMO_MERCHANT_PARTNER_CODE", PARTNER);
  vi.stubEnv("MOMO_MERCHANT_ACCESS_KEY", TEST_KEY);
  vi.stubEnv("MOMO_MERCHANT_SECRET_KEY", TEST_SECRET);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("verifies a MoMo success and credits a purchase exactly once even for concurrent IPNs", async () => {
  const current = await reserveMomoCheckout(momoGateway()!, "buyer");
  expect((await ipn(signed(current.reference, { amount: 59_999 }))).status).toBe(409);
  expect((await ipn({ ...signed(current.reference), signature: "9".repeat(64) })).status).toBe(401);
  expect((await ipn(signed(current.reference, { resultCode: 9000 }))).status).toBe(204);
  expect(await getMinuteBalance("buyer")).toMatchObject({ paidMs: 0 });
  await expect(reportMinutePayment("buyer", { reference: current.reference, transactionId: "4088878653" })).rejects.toMatchObject({ status: 409 });
  const acks = await Promise.all([ipn(signed(current.reference)), ipn(signed(current.reference))]);
  expect(acks.map(a => a.status)).toEqual([204, 204]);
  expect(await getMinuteBalance("buyer")).toMatchObject({ paidMs: 36_000_000 });
  expect(await getMinuteOrder("buyer")).toMatchObject({ paidAt: expect.any(Number) });
  const next = await reserveMomoCheckout(momoGateway()!, "buyer");
  expect(next.reference).not.toBe(current.reference);
  expect((await ipn(signed(next.reference))).status).toBe(409);
  expect(await getMinuteBalance("buyer")).toMatchObject({ paidMs: 36_000_000 });
});

it("preserves an open manual QR order and never credits sandbox payments", async () => {
  state.store.set("server_minute_orders/buyer", { reference: "EZN000000000001", createdAt: 1 });
  expect((await reserveMomoCheckout(momoGateway()!, "buyer")).reference).toBe("EZN000000000001");
  vi.stubEnv("MOMO_MERCHANT_MODE", "sandbox");
  const test = await reserveMomoCheckout(momoGateway()!, "buyer");
  expect((await ipn(signed(test.reference))).status).toBe(204);
  expect(await getMinuteBalance("buyer")).toMatchObject({ paidMs: 0 });
  expect(await getMinuteOrder("buyer")).toEqual({ reference: "EZN000000000001", createdAt: 1 });
  expect(state.store.get("server_momo_sandbox_receipts/4088878653")).toBeDefined();
  expect(state.store.get("server_momo_receipts/4088878653")).toBeUndefined();
});

it("creates the hosted checkout with a signed server request and reconciles a missing IPN by query", async () => {
  const config = momoGateway()!;
  const transport = vi.fn(async (input: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    expect(body.signature).toMatch(/^[a-f0-9]{64}$/);
    expect(body.partnerCode).toBe(PARTNER);
    if (input.endsWith("/create")) {
      expect(body).toMatchObject({ autoCapture: true, requestType: "captureWallet",
        ipnUrl: "https://noting.io.vn/api/payments/momo/ipn", amount: 60_000 });
      return Response.json({ ...body, resultCode: 0, payUrl: "https://payment.momo.vn/v2/gateway/pay?t=sample" });
    }
    return Response.json({ ...body, amount: 60_000, resultCode: 0, transId: 4088878653 });
  });
  vi.stubGlobal("fetch", transport);
  const order = await beginMomoCheckout(config, "buyer");
  expect(order.checkoutUrl).toBe("https://payment.momo.vn/v2/gateway/pay?t=sample");
  expect(await getMinuteBalance("buyer")).toMatchObject({ paidMs: 0 });
  expect(await beginMomoCheckout(config, "buyer")).toEqual(order);
  expect(transport).toHaveBeenCalledTimes(1);
  expect(await refreshMomoCheckout(config, "buyer")).toMatchObject({ paidAt: expect.any(Number) });
  expect(await getMinuteBalance("buyer")).toMatchObject({ paidMs: 36_000_000 });
});

it("keeps the webhook inactive when integration credentials are missing", async () => {
  vi.stubEnv("MOMO_MERCHANT_SECRET_KEY", "");
  expect((await ipn({})).status).toBe(503);
  expect(state.store.size).toBe(0);
});
