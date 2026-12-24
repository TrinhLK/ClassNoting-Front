import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { makeRequest } from "@/tests/helpers/fixtures";
import { POST } from "@/app/api/gemini/route";

const access = vi.hoisted(() => ({ personal: false }));
vi.mock("@/app/lib/rate-limit", () => ({ checkRateLimit: () => ({ allowed: true }) }));
vi.mock("@/app/lib/extension-auth", () => ({ verifyExtensionAuth: async () => ({ uid: "test-user" }) }));
vi.mock("@/app/lib/ai-account", async () => ({
  ...await vi.importActual<typeof import("@/app/lib/ai-account")>("@/app/lib/ai-account"),
  authorizeAiUsage: async () => ({ apiKey: "test-key", personal: access.personal }),
}));

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset().mockImplementation(async () =>
    new Response("Your prepayment credits are depleted.", { status: 402 }));
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each([
  [false, "AI_BALANCE_EMPTY", /EzNoting đã hết.*liên kết Gemini API key/i],
  [true, "PERSONAL_AI_BALANCE_EMPTY", /key của bạn đã hết số dư/],
])("names an empty Gemini balance (personal key: %s) after one call", async (personal, code, message) => {
  access.personal = personal;
  const response = await POST(makeRequest({ mode: "segment", sessionId: "live-1", text: "Transcript" }));
  expect(response.status).toBe(402);
  const data = await response.json();
  expect(data).toMatchObject({ code, settingsUrl: "/settings#gemini" });
  expect(data.error).toMatch(message);
  expect(fetchMock).toHaveBeenCalledOnce();
});
