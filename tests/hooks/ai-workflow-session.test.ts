import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useSummarize } from "@/app/hooks/useSummarize";
import { useTaskExtraction } from "@/app/hooks/useTaskExtraction";
import { postGemini, requestSummary } from "@/app/lib/api";
import { mockMeeting } from "@/tests/helpers/fixtures";
import { getMeetingById, updateMeetingProcess } from "@/app/lib/db";

vi.mock("@/app/lib/api", () => ({ postGemini: vi.fn(), requestSummary: vi.fn(), uploadAudioToFirebase: vi.fn() }));
vi.mock("@/app/lib/minute-client", () => ({ minuteRequest: async () => ({ balance: { canUsePremium: true } }) }));
vi.mock("@/app/lib/db", () => ({
  updateMeetingProcess: vi.fn(async () => {}),
  getMeetingById: vi.fn(),
  getMembers: vi.fn(async () => []),
}));
vi.mock("@/app/context/AuthContext", () => ({ useAuth: () => ({ user: { uid: "user_test_1" } }) }));
vi.mock("@/app/context/GlobalUIProvider", () => ({ useGlobalUI: () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() },
  confirm: vi.fn(async () => true),
}) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

beforeEach(() => {
  vi.mocked(postGemini).mockReset().mockResolvedValue({ summary: "[]" });
  vi.mocked(requestSummary).mockReset().mockResolvedValue("Summary");
  vi.mocked(updateMeetingProcess).mockClear();
  vi.mocked(getMeetingById).mockImplementation(async id => mockMeeting({ id }));
});

it("sends a versioned reference and never writes the summary from the client", async () => {
  const source = { path: "users/user_test_1/uploads/word/template.docx", name: "Template.docx", formIndex: 3 };
  const hook = renderHook(() => useSummarize());
  await act(async () => {
    await hook.result.current(mockMeeting({ summary: "Bản cũ" }), {
      id: "word-template", name: "Template", description: "", structure: "## Nội dung", isCustom: true, wordSource: source,
    });
  });
  expect(requestSummary).toHaveBeenCalledWith("summary-meeting_test_1", expect.any(String), {
    id: "word-template", custom: true, version: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(updateMeetingProcess).not.toHaveBeenCalled();
});

it("summary and task hooks reuse meeting-scoped IDs on rerun/remount and separate workflows/meetings", async () => {
  const meeting = mockMeeting();
  const other = mockMeeting({ id: "other-meeting" });
  const useWorkflows = () => ({ summarize: useSummarize(), tasks: useTaskExtraction() });
  const first = renderHook(useWorkflows);
  for (let run = 0; run < 2; run++) {
    await act(async () => {
      await first.result.current.summarize(meeting);
      await first.result.current.tasks.extractActionItems(meeting);
    });
  }
  first.unmount();
  const second = renderHook(useWorkflows);
  await act(async () => {
    await second.result.current.summarize(meeting);
    await second.result.current.tasks.extractActionItems(meeting);
    await second.result.current.summarize(other);
    await second.result.current.tasks.extractActionItems(other);
  });
  expect(vi.mocked(requestSummary).mock.calls.map(call => call[0])).toEqual([
    "summary-meeting_test_1", "summary-meeting_test_1", "summary-meeting_test_1", "summary-other-meeting",
  ]);
  expect(vi.mocked(postGemini).mock.calls.map(call => call[0].sessionId)).toEqual([
    "tasks-meeting_test_1", "tasks-meeting_test_1", "tasks-meeting_test_1", "tasks-other-meeting",
  ]);
  expect(vi.mocked(postGemini).mock.calls.every(call => call[0].mode === "extract_json")).toBe(true);
});

it("does not submit a second full report while the first is still running across hook instances", async () => {
  let complete!: (value:string)=>void;
  vi.mocked(requestSummary).mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve;}));
  const first=renderHook(()=>useSummarize());
  const second=renderHook(()=>useSummarize());
  const meeting=mockMeeting();
  let running!: Promise<void>;
  await act(async()=>{running=first.result.current(meeting);});
  await act(async()=>{await second.result.current(meeting);});
  expect(requestSummary).toHaveBeenCalledTimes(1);
  await act(async()=>{complete("Full report");await running;});
  await act(async()=>{await second.result.current(meeting);});
  expect(requestSummary).toHaveBeenCalledTimes(2);
});

it("does not overwrite another request's state when the server reports an active task", async()=>{
  vi.mocked(requestSummary).mockRejectedValueOnce(Object.assign(new Error("Still running"),{status:409,code:"AI_MEETING_BUSY"}));
  const hook=renderHook(()=>useSummarize());
  await act(async()=>{await hook.result.current(mockMeeting());});
  expect(updateMeetingProcess).not.toHaveBeenCalled();
});
