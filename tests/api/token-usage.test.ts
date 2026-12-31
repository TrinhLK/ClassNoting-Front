import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { makeRequest } from "@/tests/helpers/fixtures";

const state = vi.hoisted(() => {
  process.env.GOOGLE_AI_API_KEY = "test-gemini-key";
  return { set: vi.fn(), get: vi.fn(), personal: false };
});
vi.mock("@/app/lib/firebase-admin", () => ({
  getAdminDb: () => ({
    collection: (name: string) => ({
      doc: (id: string) => ({
        set: (...args: unknown[]) => state.set(`${name}/${id}`, ...args),
        get: () => state.get(`${name}/${id}`),
      }),
    }),
  }),
}));
vi.mock("@ljoukov/firebase-admin-cloudflare/firestore", () => ({
  FieldValue: { increment: (n: number) => ({ increment: n }), delete: () => null },
}));
vi.mock("@/app/lib/rate-limit", () => ({ checkRateLimit: () => ({ allowed: true }) }));
vi.mock("@/app/lib/extension-auth", () => ({ verifyExtensionAuth: async () => ({ uid: "alice" }) }));
vi.mock("@/app/lib/ai-account", async () => ({
  ...(await vi.importActual<typeof import("@/app/lib/ai-account")>("@/app/lib/ai-account")),
  authorizeAiUsage: async () => ({ apiKey: "test-gemini-key", personal: state.personal }),
}));

import { POST } from "@/app/api/gemini/route";
import { GET } from "@/app/api/minutes/route";

const fetchMock = vi.fn();
const gemini = (content: string, usage: object) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }], usage }));
const ask = (mode: string) => POST(makeRequest({ mode, sessionId: "chat-1", text: "Transcript", question: "Q" }));

beforeEach(() => {
  vi.useFakeTimers();
  state.set.mockReset().mockResolvedValue(undefined);
  state.get.mockReset().mockResolvedValue({ exists: false, data: () => undefined });
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  for (const level of ["info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it("adds every billed call of a request to the signed-in account, thinking tokens included", async () => {
  fetchMock
    .mockResolvedValueOnce(gemini("", { prompt_tokens: 100, completion_tokens: 0, total_tokens: 130 }))
    .mockResolvedValueOnce(gemini("Trả lời", { prompt_tokens: 100, completion_tokens: 20, total_tokens: 150 }));
  const pending = ask("qa");
  await vi.runAllTimersAsync();
  expect((await pending).status).toBe(200);
  expect(state.set).toHaveBeenCalledTimes(1);
  expect(state.set).toHaveBeenCalledWith("server_ai_tokens/alice",
    expect.objectContaining({ inputTokens: { increment: 200 }, outputTokens: { increment: 80 } }), { merge: true });
});

it("counts both OpenAI calls of a full report", async () => {
  vi.stubEnv("OPENAI_API_KEY", "test-openai-key");
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({
    status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "Biên bản" }] }],
    usage: { input_tokens: 1000, output_tokens: 300 },
  })));
  expect((await ask("full")).status).toBe(200);
  expect(state.set).toHaveBeenCalledWith("server_ai_tokens/alice",
    expect.objectContaining({ inputTokens: { increment: 2000 }, outputTokens: { increment: 600 } }), { merge: true });
});

it.each([
  ["fails", () => Promise.reject(new Error("down"))],
  ["hangs", () => new Promise(() => {})],
])("still returns the answer when saving the count %s", async (_, save) => {
  state.set.mockImplementation(save);
  fetchMock.mockResolvedValue(gemini("Trả lời", { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 }));
  const pending = ask("qa");
  await vi.runAllTimersAsync();
  expect(await (await pending).json()).toEqual({ summary: "Trả lời" });
});

it("returns the token count with the minutes, and the minutes alone when the count cannot load", async () => {
  const read = async () => (await GET(new Request("https://test.local/api/minutes"))).json();
  expect((await read()).tokens).toEqual({ inputTokens: 0, outputTokens: 0 });
  state.get.mockImplementation(async (path: string) => {
    if (path === "server_ai_tokens/alice") return { data: () => ({ inputTokens: 7, outputTokens: 3 }) };
    return { exists: false, data: () => undefined };
  });
  expect((await read()).tokens).toEqual({ inputTokens: 7, outputTokens: 3 });
  state.get.mockImplementation(async (path: string) => {
    if (path === "server_ai_tokens/alice") throw new Error("down");
    return { exists: false, data: () => undefined };
  });
  expect(await read()).toMatchObject({ tokens: null, balance: { usedMs: 0 } });
});
