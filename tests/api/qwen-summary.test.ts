import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { POST } from "@/app/api/gemini/route";
import { memoryFirestore } from "@/tests/helpers/admin-firestore";
import { makeRequest } from "@/tests/helpers/fixtures";
import { liveSummaryIssue } from "@/app/lib/live-summary-status";

const state = vi.hoisted(() => ({ store: new Map<string, any>(), db: null as any }));
vi.mock("@/app/lib/firebase-admin", () => ({ getAdminDb: () => state.db }));
vi.mock("@/app/lib/rate-limit", () => ({ checkRateLimit: () => ({ allowed: true }) }));
vi.mock("@/app/lib/extension-auth", () => ({ verifyExtensionAuth: async () => ({ uid: "owner" }) }));
vi.mock("@/app/lib/ai-account", async importOriginal => ({
  ...await importOriginal<typeof import("@/app/lib/ai-account")>(),
  authorizeAiUsage: async () => ({ apiKey: "private-gemini-key", personal: true }),
}));

const fetchMock = vi.fn();
const qwenUrl = "https://llm.noting.io.vn/v1/chat/completions";
const geminiUrl = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const source = "Nhóm thống nhất kiểm thử API trước khi phát hành.";
const fallbackText = "Bản tóm tắt từ Gemini";
const meetingPath = "meetings/test-meeting";
const live = {
  mode: "segment", text: source, sessionId: "test-live-session",
  aiMeeting: { kind: "live", id: "test-live-session" }, previousSummary: "Đã bàn về giao diện.",
};
const full = { mode: "full", sessionId: "summary-test-meeting", aiMeeting: { kind: "meeting", id: "test-meeting" }, summaryOperationId: "test-summary" };
const completion = (content: string, finish_reason = "stop") =>
  Response.json({ choices: [{ finish_reason, message: { content } }] });
const row = (quote = source, value = source) => JSON.stringify({ items: [{ section: 0, source: 0, quote, values: [value] }] });
const calls = () => fetchMock.mock.calls.map(([url]) => url);
const requestBody = (index = 0) => JSON.parse(fetchMock.mock.calls[index][1].body);
const segments = (items: string[]) => items.map((text, index) => ({ text, speakerId: "s", start: 66 + index * 70, end: 67 + index * 70 }));

beforeEach(() => {
  state.store.clear();
  state.db = memoryFirestore(state.store);
  state.store.set(meetingPath, {
    userId: "owner", createdAt: Date.UTC(2026, 11, 21), duration: 3600,
    segments: segments([source]), speakers: [{ id: "s", name: "Lan" }],
    status: "completed", summary: "Biên bản đã lưu",
  });
  vi.stubEnv("QWEN_SUMMARIES_ENABLED", "true");
  vi.stubEnv("QWEN_API_BASE_URL", "https://llm.noting.io.vn/v1");
  vi.stubEnv("QWEN_ACCESS_CLIENT_ID", "test-id");
  vi.stubEnv("QWEN_ACCESS_CLIENT_SECRET", "test-secret");
  vi.stubEnv("GEMINI_SYSTEM_DISABLED", "0");
  vi.stubGlobal("fetch", fetchMock.mockReset());
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([source, "KHONG_CO_Y_MOI"])("serves live insight from Qwen: %s", async content => {
  fetchMock.mockResolvedValueOnce(completion(content));
  const response = await POST(makeRequest(live));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ summary: content });
  expect(calls()).toEqual([qwenUrl]);
  expect(fetchMock.mock.calls[0][1]).toMatchObject({
    redirect: "manual",
    headers: { "CF-Access-Client-Id": "test-id", "CF-Access-Client-Secret": "test-secret", "User-Agent": "EzNoting-Qwen4/1.0" },
  });
  expect(fetchMock.mock.calls[0][1].headers.Authorization).toBeUndefined();
  expect(requestBody().model).toBe("qwen4-35b-a3b");
  expect(JSON.parse(requestBody().messages[1].content)).toEqual({ text: source, previousSummary: live.previousSummary });
});

it.each([502, 503, 521])("falls back for live insight when Qwen returns %i", async status => {
  fetchMock.mockResolvedValueOnce(new Response("provider error", { status })).mockResolvedValueOnce(completion(fallbackText));
  expect(await (await POST(makeRequest(live))).json()).toEqual({ summary: fallbackText });
  expect(calls()).toEqual([qwenUrl, geminiUrl]);
  expect(fetchMock.mock.calls[1][1].headers).toEqual({ "Content-Type": "application/json", Authorization: "Bearer private-gemini-key" });
});

it.each([401, 429, 504, 524])("does not fall back for live insight when Qwen returns %i", async status => {
  fetchMock.mockResolvedValueOnce(new Response("", { status }));
  expect((await POST(makeRequest(live))).status).toBe(status === 401 ? 422 : status === 524 ? 504 : status);
  expect(calls()).toEqual([qwenUrl]);
});

it("reports a Qwen deadline without sending live insight to Gemini", async () => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const qwenDeadline = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => ms === 35_000 ? qwenDeadline.signal : timeout(ms));
  fetchMock.mockImplementationOnce(async (_, { signal }) => {
    qwenDeadline.abort();
    signal.throwIfAborted();
  });
  expect((await POST(makeRequest(live))).status).toBe(504);
  expect(calls()).toEqual([qwenUrl]);
});

it("does not call Gemini after the client cancels", async () => {
  const abort = new AbortController();
  fetchMock.mockImplementationOnce(async (_, { signal }) => {
    abort.abort();
    signal.throwIfAborted();
  });
  await POST(new Request("https://noting.io.vn/api/gemini", {
    method: "POST", body: JSON.stringify(live), signal: abort.signal,
  }));
  expect(calls()).toEqual([qwenUrl]);
});

it("uses Gemini when the Qwen deployment flag is disabled", async () => {
  vi.stubEnv("QWEN_SUMMARIES_ENABLED", "false");
  fetchMock.mockResolvedValueOnce(completion(fallbackText));
  expect(await (await POST(makeRequest(live))).json()).toEqual({ summary: fallbackText });
  expect(calls()).toEqual([geminiUrl]);
});

it.each([["QWEN_API_BASE_URL", "https://other.invalid/v1"], ["QWEN_ACCESS_CLIENT_SECRET", ""]])
("fails closed without disclosing content if %s is misconfigured", async (key, value) => {
  vi.stubEnv(key, value);
  expect((await POST(makeRequest(live))).status).toBe(503);
  expect(calls()).toEqual([]);
});

it("keeps other Gemini features on their existing provider", async () => {
  fetchMock.mockResolvedValueOnce(completion("[]"));
  expect((await POST(makeRequest({ ...live, mode: "extract_json" }))).status).toBe(200);
  expect(calls()).toEqual([geminiUrl]);
});

it("summarizes paged transcript and chat, preserving timestamps across Qwen chunks and saving one validated report", async () => {
  const chat = "Minh xác nhận sẽ gửi báo cáo kiểm thử cho cả nhóm.";
  const rows = segments([source + " Kiểm tra tích hợp.".repeat(57), "Lan xác nhận phát hành sau khi nghiệm thu." + " Kiểm tra tích hợp.".repeat(57)]);
  const initial = state.store.get(meetingPath);
  state.store.set(meetingPath, { ...initial, contentPaged: true, contentGeneration: "g1", segments: [] });
  state.store.set(meetingPath + "/content/g1_0", { index: 0, generation: "g1", segments: rows });
  state.store.set(meetingPath + "/content/g1_1", { index: 1, generation: "g1",
    chatMessages: [{ sender: "Minh", text: chat, timestamp: initial.createdAt + 210_000 }] });
  fetchMock.mockResolvedValueOnce(completion(row()))
    .mockImplementationOnce(async (_, options) => {
      const evidence = JSON.parse(JSON.parse(options.body).messages[1].content).evidence;
      const index = evidence.findIndex((item: { text: string }) => item.text === chat);
      expect(index).toBeGreaterThanOrEqual(0);
      return completion(JSON.stringify({ items: [{ section: 0, source: index, quote: chat, values: [chat] }] }));
    });
  const response = await POST(makeRequest(full));
  expect(response.status).toBe(200);
  const { summary } = await response.json();
  expect(summary).toContain("[01:06]");
  expect(summary).toContain("[03:30]");
  expect(summary).toContain(chat);
  expect(calls()).toEqual([qwenUrl, qwenUrl]);
  expect(requestBody().response_format).toEqual({ type: "json_object" });
  expect(state.store.get(meetingPath)).toMatchObject({ status: "completed", summary, summaryProgress: { stage: "completed" } });
});

it.each([["length", row()], ["stop", row("Trích dẫn không tồn tại")], ["stop", "not-json"], ["stop", row(source, "Chi phí 700 triệu")]])
("keeps an invalid Qwen result away from Gemini and the saved report (%s, %s)", async (finish, invalid) => {
  fetchMock.mockResolvedValueOnce(completion(invalid, finish));
  const response = await POST(makeRequest(full));
  expect(response.status).toBe(422);
  expect(calls()).toEqual([qwenUrl]);
  expect(state.store.get(meetingPath)).toMatchObject({ status: "completed", summary: "Biên bản đã lưu" });
});

it("preserves the saved report and marks the operation failed when both providers fail", async () => {
  fetchMock.mockResolvedValueOnce(new Response("", { status: 503 })).mockResolvedValueOnce(completion("invalid JSON"));
  expect((await POST(makeRequest(full))).status).toBe(422);
  expect(calls()).toEqual([qwenUrl, geminiUrl]);
  expect(state.store.get(meetingPath)).toMatchObject({
    status: "completed", summary: "Biên bản đã lưu", summaryProgress: { stage: "failed" },
  });
});

it("rejects a full summary for another owner's meeting before sending any data", async () => {
  state.store.get(meetingPath).userId = "other";
  expect((await POST(makeRequest(full))).status).toBe(403);
  expect(fetchMock).not.toHaveBeenCalled();
});

it("regenerates a saved meeting whose existing counter would cross the former daily room cap", async () => {
  const now = Date.now();
  const roomHash = createHash("sha256").update(JSON.stringify(["owner", "test-meeting"])).digest("hex");
  const path = `server_ai_execution/room-${roomHash}`;
  state.store.set(path, { day: Math.floor(now / 86_400_000), minute: Math.floor(now / 60_000), calls: 1, units: 640_586 });
  vi.stubEnv("QWEN_SUMMARIES_ENABLED", "false");
  fetchMock.mockResolvedValueOnce(completion(row()));

  const response = await POST(makeRequest(full));

  expect(response.status).toBe(200);
  expect(calls()).toEqual([geminiUrl]);
  expect(state.store.get(path).units).toBeGreaterThan(650_000);
  expect(state.store.get(meetingPath)).toMatchObject({ status: "completed", summaryProgress: { stage: "completed" } });
});

it("restarts from the full source with Gemini if a later Qwen chunk fails", async () => {
  const extra = " Kiểm tra tích hợp.".repeat(200);
  state.store.get(meetingPath).segments = segments([source + extra, "Bàn về tài liệu." + extra]);
  fetchMock.mockResolvedValueOnce(completion(row(source, "Kết quả trung gian")))
    .mockResolvedValueOnce(new Response("", { status: 503 }))
    .mockResolvedValueOnce(completion(row()));
  const response = await POST(makeRequest(full));
  expect(response.status).toBe(200);
  expect((await response.json()).summary).not.toContain("Kết quả trung gian");
  expect(calls()).toEqual([qwenUrl, qwenUrl, geminiUrl]);
  expect(JSON.parse(requestBody(2).messages[1].content).evidence).toHaveLength(2);
});

it("does not apply the Gemini daily ceiling to Qwen or bypass the Qwen room rate limit", async () => {
  vi.stubEnv("GEMINI_ACCOUNT_DAILY_UNITS", "0");
  vi.stubEnv("GEMINI_SYSTEM_DISABLED", "1");
  fetchMock.mockImplementation(async () => completion(source));
  for (let i = 0; i < 5; i++) {
    expect((await POST(makeRequest(live))).status).toBe(200);
  }
  expect((await POST(makeRequest(live))).status).toBe(429);
  expect(calls()).toEqual(Array(5).fill(qwenUrl));
  const counters = Array.from(state.store.keys());
  expect(counters.some(key => key.startsWith("server_ai_execution/qwen-room-"))).toBe(true);
  expect(counters.some(key => key.startsWith("server_ai_execution/room-"))).toBe(false);
});

it("keeps retrying the VPS if it went offline while Gemini was out of daily quota", async () => {
  vi.stubEnv("GEMINI_ACCOUNT_DAILY_UNITS", "0");
  fetchMock.mockResolvedValueOnce(new Response("", { status: 503 })).mockResolvedValueOnce(completion(source));
  const first = await POST(makeRequest(live));
  expect(first.status).toBe(429);
  expect(liveSummaryIssue(await first.json(), 4)).toMatchObject({ automatic: true, retryAt: expect.any(Number) });
  expect((await POST(makeRequest(live))).status).toBe(200);
  expect(calls()).toEqual([qwenUrl, qwenUrl]);
});

it("waits for Qwen after a full-summary queue rejection", async () => {
  fetchMock.mockResolvedValueOnce(new Response("", { status: 429, headers: { "Retry-After": "0" } }))
    .mockResolvedValueOnce(completion(row()));
  expect((await POST(makeRequest(full))).status).toBe(200);
  expect(calls()).toEqual([qwenUrl, qwenUrl]);
});

it("corrects a uniquely grounded Gemini quote and omits unsupported rows with a visible note", async () => {
  const unrelated = "Minh sẽ gửi báo cáo nghiệm thu.";
  state.store.get(meetingPath).segments = segments([unrelated, source, unrelated]);
  vi.stubEnv("QWEN_SUMMARIES_ENABLED", "false");
  const items = [
    { section: 0, source: 0, quote: source, values: ["Đã chốt kiểm thử API"] },
    { section: 0, source: 1, quote: unrelated, values: ["Trích dẫn có nhiều nguồn"] },
    { section: 0, source: 1, quote: source, values: ["Chi phí 700 triệu"] },
    { section: 0, source: 1, quote: "Trích dẫn không có trong transcript", values: ["Không được lưu"] },
  ];
  fetchMock.mockResolvedValueOnce(completion("\x60\x60\x60json\n" + JSON.stringify({ items }) + "\n\x60\x60\x60"));

  const response = await POST(makeRequest(full));
  expect(response.status).toBe(200);
  const { summary } = await response.json();
  expect(summary).toContain("[02:16] Đã chốt kiểm thử API");
  expect(summary).toContain("Đã bỏ 3 mục");
  expect(summary).not.toMatch(/700 triệu|Không được lưu|Trích dẫn có nhiều nguồn/);
  expect(state.store.get(meetingPath)).toMatchObject({ status: "completed", summary });
  expect(calls()).toEqual([geminiUrl]);
  expect(JSON.parse(requestBody().messages[1].content).evidence[1].source).toBe(1);
});

it("preserves the previous report when Gemini returns only rows that fail grounding", async () => {
  vi.stubEnv("QWEN_SUMMARIES_ENABLED", "false");
  fetchMock.mockResolvedValueOnce(completion(row(source, "Chi phí 700 triệu")));

  const response = await POST(makeRequest(full));
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ code: "AI_SUMMARY_INVALID", error: expect.stringContaining("Không có mục nào") });
  expect(state.store.get(meetingPath)).toMatchObject({ status: "completed", summary: "Biên bản đã lưu" });
});

it.each([
  { count: 616, qwenFails: false, geminiCalls: 0, end: "[51:15]" },
  { count: 616, qwenFails: true, geminiCalls: 3, end: "[51:15]" },
  { count: 1501, qwenFails: false, geminiCalls: 0, end: "[125:00]" },
])("covers all $count paged transcript rows when the first Qwen batch fails=$qwenFails", async ({ count, qwenFails, geminiCalls, end }) => {
  const input = Array.from({ length: count }, (_, i) => `Nhóm kiểm thử đề mục số ${i} trước khi phát hành thư viện. Nội dung thuộc về cuộc họp giả lập.`);
  const rows = input.map((text, i) => ({ text, speakerId: "s", start: i * 5, end: i * 5 + 1 }));
  const generation = "synthetic-616";
  state.store.set(meetingPath, { ...state.store.get(meetingPath), contentPaged: true, contentGeneration: generation, segments: [] });
  for (let offset = 0; offset < rows.length; offset += 50) {
    state.store.set(`${meetingPath}/content/${offset}`, {
      generation, index: offset, segments: rows.slice(offset, offset + 50),
    });
  }
  fetchMock.mockImplementation(async (url, options) => {
    if (url === qwenUrl && qwenFails) return new Response("", { status: 503 });
    const batch = JSON.parse(JSON.parse(options.body).messages[1].content).evidence;
    const index = batch.length - 1;
    return completion(JSON.stringify({ items: [{ section: 0, source: index, quote: batch[index].text, values: [batch[index].text] }] }));
  });

  const response = await POST(makeRequest(full));

  expect(response.status).toBe(200);
  const { summary } = await response.json();
  expect(summary).toContain(end);
  expect(summary).toContain(input.at(-1));
  expect(calls().filter(url => url === qwenUrl).length).toBeGreaterThanOrEqual(qwenFails ? 1 : 5);
  expect(calls().filter(url => url === geminiUrl)).toHaveLength(geminiCalls);
  const processed = fetchMock.mock.calls.flatMap(([url], index) =>
    qwenFails && url === qwenUrl ? [] : JSON.parse(requestBody(index).messages[1].content).evidence.map((row: { text: string }) => row.text));
  expect(processed.sort()).toEqual(input.sort());
  expect(state.store.get(meetingPath)).toMatchObject({ status: "completed", summary, summaryProgress: { stage: "completed" } });
});

it("keeps the saved report if Qwen goes offline and its fallback fails", async () => {
  const extra = " Kiểm tra tích hợp.".repeat(215);
  state.store.get(meetingPath).segments = segments(Array.from({ length: 20 }, () => source + extra));
  fetchMock.mockResolvedValueOnce(completion(row())).mockImplementation(async () => new Response("", { status: 503 }));

  expect((await POST(makeRequest(full))).status).toBe(503);
  expect(calls()).toContain(qwenUrl);
  expect(calls()).toContain(geminiUrl);
  expect(state.store.get(meetingPath)).toMatchObject({ status: "completed", summary: "Biên bản đã lưu", summaryProgress: { stage: "failed" } });
});

it("splits an inference timeout into smaller Qwen requests without sending transcript to Gemini", async () => {
  const second = "Minh nhận nhiệm vụ theo dõi log.";
  state.store.get(meetingPath).segments = segments([source, second]);
  fetchMock.mockResolvedValueOnce(new Response("", { status: 504 }))
    .mockResolvedValueOnce(completion(row())).mockResolvedValueOnce(completion(row(second, second)));
  const response = await POST(makeRequest(full));
  expect(response.status).toBe(200);
  expect((await response.json()).summary).toContain("[02:16]");
  expect(calls()).toEqual([qwenUrl, qwenUrl, qwenUrl]);
});

it("allows two Gemini re-summaries for an old meeting and leaves Qwen available", async () => {
  vi.stubEnv("QWEN_SUMMARIES_ENABLED", "false");
  fetchMock.mockImplementation(async () => completion(row()));
  for (const index of [1, 2]) {
    state.store.get(meetingPath).segments = segments([source, `Thay đổi lần ${index}.`]);
    expect((await POST(makeRequest({ ...full, summaryOperationId: `retry-${index}` }))).status).toBe(200);
  }
  state.store.get(meetingPath).segments = segments([source, "Thay đổi lần ba."]);
  const blocked = await POST(makeRequest({ ...full, summaryOperationId: "retry-3" }));
  expect(blocked.status).toBe(429);
  expect(await blocked.json()).toMatchObject({ code: "AI_GEMINI_RESUMMARY_LIMIT" });
  expect(calls()).toEqual([geminiUrl, geminiUrl]);

  vi.stubEnv("QWEN_SUMMARIES_ENABLED", "true");
  expect((await POST(makeRequest({ ...full, summaryOperationId: "retry-qwen" }))).status).toBe(200);
  expect(calls()).toEqual([geminiUrl, geminiUrl, qwenUrl]);
});

it("counts Gemini once for a multipart re-summary and leaves the initial summary free of this limit", async () => {
  vi.stubEnv("QWEN_SUMMARIES_ENABLED", "false");
  const initial = state.store.get(meetingPath);
  const filler = " Kiểm tra tích hợp.".repeat(180);
  state.store.set(meetingPath, { ...initial, summary: "", segments: segments(Array.from({ length: 20 }, () => source + filler)) });
  fetchMock.mockImplementation(async () => completion(row()));
  expect((await POST(makeRequest(full))).status).toBe(200);
  expect(calls().length).toBeGreaterThan(1);
  const allowance = () => [...state.store.entries()].filter(([key]) => key.startsWith("server_ai_execution/gemini-resummary-"));
  expect(allowance()).toEqual([]);

  state.store.get(meetingPath).segments[0].text += " Đã cập nhật.";
  expect((await POST(makeRequest({ ...full, summaryOperationId: "second-summary" }))).status).toBe(200);
  expect(allowance()).toHaveLength(1);
  expect(allowance()[0][1]).toMatchObject({ used: 1 });
});

const quick = { ...full, summaryMode: "quick" };
it("reads long paged sources and chat once per template with just one small inference", async () => {
  const m = state.store.get(meetingPath);
  Object.assign(m, { contentPaged: true, contentGeneration: "g", segments: [], summaryNeedsReview: true });
  for (let i = 0; i < 120; i++) {
    state.store.set(meetingPath + "/content/g_" + i, { generation: "g", index: i,
      segments: Array.from({ length: 50 }, (_, j) => ({ speakerId: "s", start: i * 50 + j,
        text: i === 61 && j === 0 ? "Nhóm đã chốt phương án 35." : "Đang trao đổi về kế hoạch thử nghiệm số " + (i * 50 + j) })) });
  }
  state.store.set(meetingPath + "/content/g_chat", { generation: "g", index: 120,
    chatMessages: [{ sender: "Minh", text: "Minh sẽ gửi báo cáo trước thứ năm.", timestamp: m.createdAt + 6100000 }] });
  fetchMock.mockImplementation(async (_, options) => {
    const lines = JSON.parse(JSON.parse(options.body).messages[1].content);
    expect(lines.length).toBeLessThanOrEqual(4);
    return completion(JSON.stringify({ lines }));
  });
  for (const id of ["GENERAL", "DAILY_STANDUP", "BRAINSTORMING", "BOARD_MEETING"]) {
    const response = await POST(makeRequest({ ...quick, summaryTemplate: { id, custom: false } }));
    expect(response.status).toBe(200);
    const { summary } = await response.json();
    if (id === "GENERAL") {
      expect(summary).toContain("phương án 35");
      expect(summary).toContain("Minh sẽ gửi");
    }
    expect(state.store.get(meetingPath)).toMatchObject({ summary, summaryNeedsReview: false });
  }
  expect(calls()).toEqual(Array(4).fill(qwenUrl));
});

it.each([429,504,524])("keeps timestamped extracts without Gemini or retries for quick mode on %i", async status => {
  fetchMock.mockResolvedValueOnce(new Response("", { status }));
  const response = await POST(makeRequest(quick));
  expect(response.status).toBe(200);
  const { summary } = await response.json();
  expect(summary).toContain("chỉ gồm trích đoạn");
  expect(summary).toContain("[01:06] Lan — " + source);
  expect(calls()).toEqual([qwenUrl]);
});

it("uses compact Gemini only on an outage and discards invented text", async () => {
  fetchMock.mockResolvedValueOnce(new Response("", { status: 502 })).mockResolvedValueOnce(completion('{"lines":["Duyệt chi 999 triệu"]}'));
  const response = await POST(makeRequest(quick));
  expect((await response.json()).summary).not.toContain("999");
  expect(calls()).toEqual([qwenUrl, geminiUrl]);
  expect(requestBody(1).max_tokens).toBe(180);
});

it("rejects a stale quick report if the source changes during inference", async () => {
  fetchMock.mockImplementationOnce(async () => {
    state.store.get(meetingPath).segments = segments(["Bản mới"]);
    return completion('{"lines":[]}');
  });
  expect((await POST(makeRequest(quick))).status).toBe(409);
  expect(state.store.get(meetingPath).summary).toBe("Biên bản đã lưu");
});

it("renders a custom table from verified sources and keeps negated decisions outside resolutions", async () => {
  const { summaryTemplateVersion } = await import("@/app/lib/summary-template-spec");
  const custom = { structure: "# Phiên họp\n## Quyết định\n## Nội dung\n| Người nói | Nội dung |\n| --- | --- |" };
  state.store.set("users/owner/templates/custom", custom);
  state.store.get(meetingPath).segments = segments(["Nhóm chưa thống nhất phương án A | B."]);
  fetchMock.mockResolvedValueOnce(completion('{"lines":["thống nhất phương án A"]}'));
  const res = await POST(makeRequest({ ...quick, summaryTemplate: { id: "custom", custom: true, version: await summaryTemplateVersion(custom) } }));
  const { summary } = await res.json();
  expect(summary).toContain("## Quyết định\n\nChưa tìm thấy");
  expect(summary).toContain("| [01:06] Lan | Nhóm chưa thống nhất phương án A \\| B. |");
});

it("returns a quick report on the server AI deadline, without a second model request", async () => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => ms <= 41_000 ? deadline.signal : timeout(ms));
  fetchMock.mockImplementationOnce(async () => {
    deadline.abort(new DOMException("Timeout", "TimeoutError"));
    throw deadline.signal.reason;
  });
  const res = await POST(makeRequest(quick));
  expect(res.status).toBe(200);
  expect((await res.json()).summary).toContain("chỉ gồm trích đoạn");
  expect(calls()).toEqual([qwenUrl]);
});
