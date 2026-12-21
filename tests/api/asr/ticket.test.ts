import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), limit: vi.fn() }));
vi.mock("@/app/lib/extension-auth", () => ({ verifyExtensionAuth: mocks.auth }));
vi.mock("@/app/lib/rate-limit", () => ({ checkRateLimit: mocks.limit }));
import { POST } from "@/app/api/asr/ticket/route";

const SECRET = "test-asr-ticket-secret";
const post = () => new Request("https://app.test/api/asr/ticket", { method: "POST" });
const decode = (ticket: string) =>
  JSON.parse(Buffer.from(ticket.split(".")[1], "base64url").toString("utf8"));

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("ASR_TICKET_SECRET", SECRET);
  mocks.auth.mockResolvedValue({ uid: "u1" });
  mocks.limit.mockReturnValue({ allowed: true });
});

describe("POST /api/asr/ticket", () => {
  it("rejects requests without a valid Firebase ID token", async () => {
    mocks.auth.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
    expect((await POST(post())).status).toBe(401);
  });

  it("issues a 60-second single-use ticket bound to the signed-in user", async () => {
    const res = await POST(post());
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const { ticket, expiresAt } = await res.json();
    const payload = decode(ticket);
    expect(payload).toMatchObject({ uid: "u1", aud: "asr" });
    expect(payload.exp - payload.iat).toBe(60);
    expect(expiresAt).toBe(payload.exp * 1000);
    const second = await (await POST(post())).json();
    expect(decode(second.ticket).jti).not.toBe(payload.jti);
  });

  it("rate limits per user", async () => {
    mocks.limit.mockReturnValue({ allowed: false });
    expect((await POST(post())).status).toBe(429);
    expect(mocks.limit).toHaveBeenCalledWith("asr:ticket:u1", 30, 60_000);
  });

  it("reports missing configuration instead of issuing unsigned tickets", async () => {
    vi.stubEnv("ASR_TICKET_SECRET", "");
    const res = await POST(post());
    expect(res.status).toBe(503);
  });
});
