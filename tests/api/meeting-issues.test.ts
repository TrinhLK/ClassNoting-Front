import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { memoryFirestore } from "@/tests/helpers/admin-firestore";
import { POST as gemini } from "@/app/api/gemini/route";
import { POST as report } from "@/app/api/meetings/[id]/report/route";
import { PATCH as review } from "@/app/api/admin/meeting-reports/route";
import { PATCH as markNotice, POST as notice } from "@/app/api/notifications/route";
import { AiAccountError } from "@/app/lib/ai-account";

const state = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
  summary: vi.fn(),
  admin: vi.fn(),
}));
vi.mock("@/app/lib/firebase-admin", () => ({ getAdminDb: () => memoryFirestore(state.store) }));
vi.mock("@/app/lib/extension-auth", () => ({ verifyExtensionAuth: async () => ({ uid: "owner", email: "owner@example.invalid" }) }));
vi.mock("@/app/lib/admin-auth", () => ({ verifySystemAdmin: state.admin }));
vi.mock("@/app/lib/ai-account", async importOriginal => ({
  ...await importOriginal<typeof import("@/app/lib/ai-account")>(),
  authorizeAiUsage: async () => ({ personal: false, apiKey: "unused" }),
}));
vi.mock("@/app/lib/secure-summary", () => ({ createSecureSummary: state.summary }));

function request(body: unknown, method = "POST") {
  return new Request("https://example.invalid", { method, body: JSON.stringify(body) });
}

const meeting = { params: Promise.resolve({ id: "meeting-1" }) };
beforeEach(() => {
  state.store.clear();
  state.summary.mockReset();
  state.admin.mockReset();
  state.store.set("meetings/meeting-1", { userId: "owner", title: "CLC1", segments: [{ text: "Private transcript" }] });
});

describe("meeting failure history and reports", () => {
  it("persists the summary failure and attaches it to an idempotent report for the admin", async () => {
    state.summary.mockRejectedValue(new AiAccountError("AI_SOURCE_CHANGED", "Transcript vừa được cập nhật.", 409));
    const response = await gemini(request({ sessionId: "summary-meeting-1", mode: "full" }));
    expect(response.status).toBe(409);
    const result = await response.json();
    expect(result).toMatchObject({ code: "AI_SOURCE_CHANGED", noticeSaved: true });
    const stored = state.store.get(`server_meeting_notices/owner/items/${result.requestId}`);
    expect(stored).toMatchObject({ meetingId: "meeting-1", meetingTitle: "CLC1", code: "AI_SOURCE_CHANGED", action: "full" });
    expect(JSON.stringify(stored)).not.toContain("Private transcript");

    const reportId = crypto.randomUUID();
    const reportBody = { reportId, errorId: result.requestId, description: "Tôi bấm tóm tắt lại rồi gặp lỗi." };
    for (let i = 0; i < 2; i++) expect((await report(request(reportBody), meeting)).status).toBe(201);
    const path = `server_meeting_reports/${reportId}`;
    expect(state.store.get(path)).toMatchObject({ meetingTitle: "CLC1", reporterUid: "owner", relatedError: stored });
    state.admin.mockReturnValueOnce(NextResponse.json({}, { status: 403 }));
    expect((await review(request({ id: reportId }, "PATCH"))).status).toBe(403);
    state.admin.mockReturnValue({ uid: "admin" });
    expect((await review(request({ id: reportId }, "PATCH"))).status).toBe(200);
    expect(state.store.get(path)).toMatchObject({ reviewedAt: expect.any(Number) });
  });

  it("refuses notes and reports about another account's meeting", async () => {
    state.store.set("meetings/meeting-1", { userId: "other", title: "Private meeting" });
    expect((await notice(request({ id: crypto.randomUUID(), meetingId: "meeting-1", code: "SUMMARY_TIMEOUT" }))).status).toBe(404);
    expect((await report(request({ reportId: crypto.randomUUID(), draftTitle: "My draft", description: "Lỗi" }), meeting)).status).toBe(404);
    expect(state.store.size).toBe(1);
  });
});


it("marks selected notices only under the authenticated account and stores an account-wide cutoff", async () => {
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  const timestamp = Date.now() - 1000;
  const keys = [`server_meeting_notices/owner/items/${first}`, `server_meeting_notices/owner/items/${second}`,
    `server_meeting_notices/other/items/${second}`];
  for (const key of keys) state.store.set(key, { createdAt: timestamp });
  const selected = await markNotice(request({ ids: [first, first] }, "PATCH"));
  expect(selected.status).toBe(200);
  expect(state.store.get(keys[0])).toMatchObject({ readAt: expect.any(Number) });
  expect(state.store.get(keys[1])).toEqual({ createdAt: timestamp });
  const everything = await markNotice(request({ all: true }, "PATCH"));
  expect(everything.status).toBe(200);
  const { readThrough } = await everything.json();
  expect(readThrough).toBeGreaterThan(timestamp);
  expect(state.store.get("server_meeting_notices/owner")).toMatchObject({ readThrough });
  expect(state.store.get(keys[1])).toEqual({ createdAt: timestamp });
  expect(state.store.get(keys[2])).toEqual({ createdAt: timestamp });
  expect(state.store.has("server_meeting_notices/other")).toBe(false);
  expect((await markNotice(request({ all: true, ids: [first] }, "PATCH"))).status).toBe(400);
});
