import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { memoryFirestore } from "@/tests/helpers/admin-firestore";
import { GET as adminGet, PUT } from "@/app/api/admin/momo-qr/route";
import { GET as buyerGet } from "@/app/api/minutes/momo-qr/route";

const state = vi.hoisted(() => ({ db: null as unknown, store: new Map<string, unknown>() }));
vi.mock("@/app/lib/firebase-admin", () => ({ getAdminDb: () => state.db }));
vi.mock("@/app/lib/admin-auth", async () => {
  const { NextResponse } = await import("next/server");
  return { verifySystemAdmin: (req: Request) => req.headers.get("Authorization") === "Bearer admin"
    ? { uid: "admin" } : NextResponse.json({}, { status: 403 }) };
});
vi.mock("@/app/lib/extension-auth", async () => {
  const { NextResponse } = await import("next/server");
  return { verifyExtensionAuth: (req: Request) => req.headers.has("Authorization")
    ? { uid: "buyer" } : NextResponse.json({}, { status: 401 }) };
});

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aI2UAAAAASUVORK5CYII=";
const fetchQr = (user = "buyer") => new Request("https://noting.io.vn/api/minutes/momo-qr", {
  headers: user ? { Authorization: `Bearer ${user}` } : {},
});
const upload = (user: string, bytes: Uint8Array = Uint8Array.from(Buffer.from(png, "base64"))) =>
  new Request("https://noting.io.vn/api/admin/momo-qr", {
    method: "PUT", headers: { Authorization: `Bearer ${user}`, "Content-Type": "image/png" },
    body: new Blob([Uint8Array.from(bytes)]),
  });

beforeEach(() => {
  state.store.clear();
  state.db = memoryFirestore(state.store);
  vi.stubEnv("MOMO_PAYMENT_PHONE", "0900000000");
  vi.stubEnv("MOMO_PAYMENT_NAME", "Ví thử nghiệm");
});
afterEach(() => vi.unstubAllEnvs());

it("lets only the administrator upload the QR and serves it privately to a buyer with an open order", async () => {
  expect((await adminGet(fetchQr())).status).toBe(403);
  expect((await PUT(upload("buyer"))).status).toBe(403);
  expect((await PUT(upload("admin"))).status).toBe(200);
  expect((await buyerGet(fetchQr(""))).status).toBe(401);
  expect(await (await buyerGet(fetchQr())).json()).toEqual({ qrImage: null });
  state.store.set("server_minute_orders/buyer", { reference: "EZN000000000001" });
  const result = await buyerGet(fetchQr());
  expect(result.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await result.json()).toEqual({ qrImage: `data:image/png;base64,${png}` });
  vi.stubEnv("MOMO_PAYMENT_PHONE", "0900000001");
  expect(await (await buyerGet(fetchQr())).json()).toEqual({ qrImage: null });
});

it("rejects an invalid image without overwriting the saved QR", async () => {
  expect((await PUT(upload("admin"))).status).toBe(200);
  const old = state.store.get("server_payment_settings/momo_qr");
  expect((await PUT(upload("admin", new TextEncoder().encode("<svg/>")))).status).toBe(400);
  expect(state.store.get("server_payment_settings/momo_qr")).toEqual(old);
});
