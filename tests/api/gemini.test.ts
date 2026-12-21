import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/gemini/route";
import { makeRequest, mockMeeting, mockSegment } from "@/tests/helpers/fixtures";
import { memoryFirestore } from "@/tests/helpers/admin-firestore";
import { summaryTemplateVersion } from "@/app/lib/summary-template-spec";

const state = vi.hoisted(() => ({ store: new Map<string, unknown>(), db: {} as ReturnType<typeof memoryFirestore> }));
vi.mock("@/app/lib/firebase-admin", () => ({ getAdminDb: () => state.db }));
vi.mock("@/app/lib/extension-auth", () => ({ verifyExtensionAuth: async () => ({ uid: "owner" }) }));
vi.mock("@/app/lib/ai-account", async importOriginal => ({
  ...await importOriginal<typeof import("@/app/lib/ai-account")>(),
  authorizeAiUsage: async () => ({ apiKey: "test-gemini-key", personal: false }),
}));
vi.mock("@/app/lib/rate-limit", () => ({ checkRateLimit: () => ({ allowed: true }) }));

const provider = vi.fn();
const source = "Chi báo doanh thu kỳ này đạt 12 tỷ đồng.";
const sample = { structure: "# Báo cáo\n## Kết quả\n| Phát biểu | Nội dung |\n| --- | --- |\n| A | 25 tỷ |\nNội dung ví dụ riêng tư", sourceMode: "example" as const };
const meeting = mockMeeting({
  id: "saved", userId: "owner", status: "completed", summary: "Biên bản trước",
  createdAt: Date.parse("2026-11-30T16:30:00Z"), duration: 3600,
  segments: [mockSegment({ start: 10, end: 20, text: source })],
});
const generated = (content: string, finish_reason = "stop") => Response.json({ choices: [{ finish_reason, message: { content } }] });
const validAnswer = JSON.stringify({ items: [{ section: 0, source: 0, quote: source, values: ["Doanh thu đạt 12 tỷ đồng."] }] });
const full = (body: object = {}) => POST(makeRequest({ mode: "full", sessionId: "summary-saved", ...body }));
const payload = (index = 0) => JSON.parse(provider.mock.calls[index][1].body);

beforeEach(() => {
  vi.unstubAllEnvs();
  state.store.clear();
  state.db = memoryFirestore(state.store);
  state.store.set("meetings/saved", structuredClone(meeting));
  provider.mockReset().mockImplementation(() => generated(validAnswer));
  vi.stubGlobal("fetch", provider);
});

it("uses saved evidence, creates timestamps from the source and saves only validated output", async () => {
  const res = await full({ text: "Untrusted client data", createdAt: 1, timeZone: "Asia/Ho_Chi_Minh", summaryOperationId: "job-one" });
  expect(res.status).toBe(200);
  const prompt = payload();
  expect(prompt.max_tokens).toBe(10000);
  expect(prompt.response_format.type).toBe("json_schema");
  expect(prompt.messages.map(({ role }: { role: string }) => role)).toEqual(["system", "user"]);
  expect(prompt.messages[1].content).toContain(source);
  expect(prompt.messages[1].content).not.toContain("Untrusted client data");
  expect(prompt).not.toHaveProperty("tools");
  expect(prompt).not.toHaveProperty("sessionId");
  const { summary } = await res.json();
  expect(summary).toContain("[00:10]");
  expect(summary).toContain("23:30, ngày 30/11/2026 - 00:30, ngày 01/12/2026");
  expect(state.store.get("meetings/saved")).toMatchObject({ summary, status: "completed", summaryProgress: { stage: "completed", operationId: "job-one" } });
});

it("keeps the selected table headers and leaves example paragraphs and values out of the model request", async () => {
  state.store.set("users/owner/templates/custom", sample);
  provider.mockResolvedValue(generated(JSON.stringify({items:[{section:0,source:0,quote:source,values:["Chi","Doanh thu 12 tỷ"]}]})));
  const res = await full({ summaryTemplate: { id: "custom", custom: true, version: await summaryTemplateVersion(sample) } });
  expect(res.status).toBe(200);
  expect(payload().messages[1].content).toContain('"columns":["Phát biểu","Nội dung"]');
  expect(payload().messages[1].content).not.toMatch(/25 tỷ|Nội dung ví dụ riêng tư/);
  expect((await res.json()).summary).toContain("| Phát biểu | Nội dung |");
});

it("rejects raw templates, foreign meetings, incorrect scopes, and changed versions before calling Gemini", async () => {
  state.store.set("meetings/foreign", { ...meeting, userId: "another" });
  state.store.set("users/owner/templates/custom", sample);
  expect((await full({ templateStructure: "Raw template" })).status).toBe(400);
  expect((await full({ sessionId: "summary-foreign" })).status).toBe(403);
  expect((await full({ aiMeeting: { kind: "meeting", id: "foreign" } })).status).toBe(400);
  expect((await full({ summaryTemplate: { id: "custom", custom: true, version: "0".repeat(64) } })).status).toBe(409);
  expect(provider).not.toHaveBeenCalled();
});

it.each([
  { section: 0, source: 0, quote: "Không có trong transcript", values: ["Đã chốt"] },
  { section: 0, source: 0, quote: source, values: ["Doanh thu 25 tỷ"] },
  { section: 12, source: 0, quote: source, values: ["Doanh thu 12 tỷ"] },
])("preserves previous summary when model output fails grounding or shape: %j", async row => {
  provider.mockResolvedValue(generated(JSON.stringify({ items: [row] })));
  expect((await full()).status).toBe(422);
  expect(state.store.get("meetings/saved")).toMatchObject({ summary: meeting.summary, summaryProgress: { stage: "failed" } });
  expect(provider).toHaveBeenCalledTimes(1);
});

it("rejects truncated output without a retry and preserves the previous report", async () => {
  provider.mockResolvedValue(generated(validAnswer, "length"));
  expect((await full()).status).toBe(422);
  expect(provider).toHaveBeenCalledTimes(1);
  expect(state.store.get("meetings/saved")).toMatchObject({ summary: meeting.summary });
});

it("permits a single execution across concurrent requests and blocks a replay during the dedup window", async () => {
  let complete!: (response: Response) => void;
  provider.mockImplementation(() => new Promise<Response>(resolve => { complete = resolve; }));
  const first = full();
  await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1));
  expect((await full()).status).toBe(409);
  complete(generated(validAnswer));
  expect((await first).status).toBe(200);
  expect((await full()).status).toBe(409);
  expect(provider).toHaveBeenCalledTimes(1);
});

it("does not dispatch when the shared budget is exhausted or the switch is off", async () => {
  vi.stubEnv("GEMINI_SYSTEM_DAILY_UNITS", "0");
  expect((await full()).status).toBe(429);
  vi.stubEnv("GEMINI_SYSTEM_DISABLED", "1");
  expect((await full()).status).toBe(503);
  expect(provider).not.toHaveBeenCalled();
});

it("keeps both Gemini re-summary reservations after uncertain provider failures across operation IDs", async () => {
  provider.mockRejectedValue(new Error("provider disconnected"));
  for (let i = 0; i < 2; i++) expect((await full({ summaryOperationId: `job-${i}` })).status).toBe(503);
  const blocked = await full({ summaryOperationId: "job-3" });
  expect(blocked.status).toBe(429);
  expect(await blocked.json()).toMatchObject({ code: "AI_GEMINI_RESUMMARY_LIMIT" });
  expect(provider).toHaveBeenCalledTimes(2);
});

it("does not replace a report if the source changes while Gemini runs", async () => {
  provider.mockImplementation(async () => {
    const current = state.store.get("meetings/saved") as typeof meeting;
    state.store.set("meetings/saved", { ...current, segments: [mockSegment({ text: "Transcript mới" })] });
    return generated(validAnswer);
  });
  expect((await full()).status).toBe(409);
  expect(state.store.get("meetings/saved")).toMatchObject({ summary: meeting.summary });
});

it("fills Word using the canonical report with separate instructions and validates editable slots", async () => {
  provider.mockResolvedValue(generated('{"edits":[{"id":"p0","text":"Biên bản trước"}]}'));
  const response = await POST(makeRequest({ mode: "docx_fill", sessionId: "word-saved", text: "Client text",
    wordPlanVersion: 2, aiMeeting: { kind: "meeting", id: "saved" }, wordSlots: [{ id: "p0", text: "Mẫu" }] }));
  expect(response.status).toBe(200);
  expect(payload().messages[1].content).not.toContain("Client text");
  expect(JSON.parse(payload().messages[1].content).approvedSummary).toBe(meeting.summary);
  expect(payload().response_format.type).toBe("json_schema");
});

it("refuses an oversized HTTP body before accessing the provider", async () => {
  expect((await full({ text: "x".repeat(524289) })).status).toBe(413);
  expect(provider).not.toHaveBeenCalled();
});
