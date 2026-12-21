import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { makeRequest } from "@/tests/helpers/fixtures";
import { POST } from "@/app/api/gemini/route";

vi.mock("@/app/lib/rate-limit", () => ({ checkRateLimit: () => ({ allowed: true }) }));
vi.mock("@/app/lib/extension-auth", () => ({ verifyExtensionAuth: async () => ({ uid: "test-user" }) }));
vi.mock("@/app/lib/ai-execution", () => ({ reserveModelCall: vi.fn() }));
vi.mock("@/app/lib/ai-account", async importOriginal => ({
  ...await importOriginal<typeof import("@/app/lib/ai-account")>(),
  authorizeAiUsage: async () => ({ apiKey: "test-gemini-key", personal: false }),
}));
const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const fetchMock = vi.fn();
const body = (mode = "segment", sessionId: unknown = "workflow-123") => ({
  mode, sessionId, text: "Transcript", placeholders: ["NAME"],
});
const success = () => Response.json({ choices: [{ message: { content: "[]" } }] });
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock.mockReset().mockImplementation(success));
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each(["segment", "detect_fill", "fill_placeholders", "extract_json"])("uses credentials only in the Gemini Authorization header (%s)", async mode => {
  expect((await POST(makeRequest(body(mode)))).status).toBe(200);
  const [[url, options]] = fetchMock.mock.calls;
  expect(url).toBe(GEMINI_URL);
  expect(options.headers.Authorization).toBe("Bearer test-gemini-key");
  expect(options.body).not.toContain("test-gemini-key");
  expect(options.body).not.toContain("workflow-123");
  expect(JSON.parse(options.body).messages[0].role).toBe("system");
});

it.each([null, "", " ", 123, {}, [], "bad\r\nheader", "has space", "é", "x".repeat(129)])("blocks invalid IDs before a provider call: %j", async id => {
  expect((await POST(makeRequest(body("segment", id)))).status).toBe(400);
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each([400, 401, 403, 500, 503])("does not retry or switch models on provider status %d", async status => {
  fetchMock.mockResolvedValueOnce(new Response("provider body", { status }));
  expect((await POST(makeRequest(body()))).status).toBe(503);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("allows at most a single fallback upon a definitive model-unavailable error for non-summary work", async () => {
  fetchMock.mockResolvedValueOnce(new Response("", { status: 404 }));
  expect((await POST(makeRequest(body()))).status).toBe(200);
  expect(fetchMock.mock.calls.map(([, options]) => JSON.parse(options.body).model)).toEqual(["gemini-3.7-flash","gemini-3.6-flash"]);
});

it("fails without retry if the model response is empty", async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ choices: [] }));
  expect((await POST(makeRequest(body()))).status).toBe(422);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("reports provider throttling without retrying and caps live output separately", async () => {
  fetchMock.mockResolvedValueOnce(new Response("", { status: 429 }));
  const response = await POST(makeRequest(body()));
  expect(response.status).toBe(429);
  expect(await response.json()).toMatchObject({ code: "AI_PROVIDER_LIMIT", requestId: expect.any(String) });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(JSON.parse(fetchMock.mock.calls[0][1].body).max_tokens).toBe(1000);
});
