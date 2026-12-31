import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useSummarize } from "@/app/hooks/useSummarize";
import { requestSummary } from "@/app/lib/api";
import { updateMeetingProcess } from "@/app/lib/db";
import { markSummaryCancelled, readSummaryOwner } from "@/app/lib/summary-cancel";
import { beginSummaryJob, getSummaryJob } from "@/app/lib/summary-jobs";
import { notifySummaryDone } from "@/app/lib/summary-notify";
import { waitForServerSummary } from "@/app/lib/summary-wait";
import { mockMeeting } from "@/tests/helpers/fixtures";

const toast = vi.hoisted(() => ({
  info: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
}));
vi.mock("@/app/lib/api", () => ({ requestSummary: vi.fn(), uploadAudioToFirebase: vi.fn() }));
vi.mock("@/app/lib/minute-client", () => ({
  minuteRequest: async () => ({ balance: { canUsePremium: true } }),
}));
vi.mock("@/app/lib/db", () => ({ updateMeetingProcess: vi.fn(async () => {}) }));
vi.mock("@/app/lib/summary-cancel", () => ({
  markSummaryCancelled: vi.fn(async () => true),
  readSummaryOwner: vi.fn(),
}));
vi.mock("@/app/lib/meeting-issues-client", () => ({ saveClientSummaryFailure: vi.fn() }));
vi.mock("@/app/lib/summary-notify", () => ({ askSummaryNotifications: vi.fn(), notifySummaryDone: vi.fn() }));
vi.mock("@/app/lib/summary-wait", () => ({ waitForServerSummary: vi.fn() }));
vi.mock("@/app/context/AuthContext", () => ({ useAuth: () => ({ user: { uid: "u1" } }) }));
vi.mock("@/app/context/GlobalUIProvider", () => ({ useGlobalUI: () => ({ toast }) }));

beforeEach(() => {
  vi.clearAllMocks();
});

it("shows the job from the click and, when cancelled, restores the meeting instead of saving or failing", async () => {
  const meeting = mockMeeting({ id: "cancel-me", status: "completed", summary: "Old report" });
  const job = beginSummaryJob(meeting.id, "Mẫu A")!;
  let finish!: (result: { summary: string; saved: boolean }) => void;
  vi.mocked(requestSummary).mockImplementation(
    (...args) =>
      new Promise((resolve, reject) => {
        finish = resolve;
        (args[7] as AbortSignal).addEventListener("abort", () =>
          reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
        );
      }),
  );
  const { result } = renderHook(() => useSummarize());
  let run!: Promise<void>;
  act(() => {
    run = result.current(meeting, "Transcript");
  });
  await vi.waitFor(() => expect(requestSummary).toHaveBeenCalled());
  expect(vi.mocked(updateMeetingProcess).mock.calls[0][1]).toMatchObject({
    status: "summarizing",
    summaryProgress: {
      operationId: job.operationId,
      stage: "preparing",
      previousStatus: "completed",
      templateName: "Mẫu A",
    },
  });

  job.controller.abort();
  await act(async () => {
    await run;
  });
  void finish;
  expect(markSummaryCancelled).toHaveBeenCalledWith("cancel-me", job.operationId, "completed");
  expect(vi.mocked(updateMeetingProcess)).toHaveBeenCalledTimes(1);
  expect(toast.error).not.toHaveBeenCalled();
  expect(toast.info).toHaveBeenCalledWith("Đã huỷ tóm tắt.");
  expect(getSummaryJob(meeting.id)).toBeUndefined();
});

it("does not overwrite the meeting when another tab cancelled the run while the AI was writing", async () => {
  const meeting = mockMeeting({ id: "other-tab", status: "completed" });
  vi.mocked(requestSummary).mockResolvedValue({ summary: "New report", saved: false });
  vi.mocked(readSummaryOwner).mockImplementation(async () => {
    const operationId =
      vi.mocked(updateMeetingProcess).mock.calls[0][1].summaryProgress!.operationId;
    return { operationId, stage: "cancelled", startedAt: 1, updatedAt: 2 };
  });
  const { result } = renderHook(() => useSummarize());
  await act(async () => {
    await result.current(meeting, "Transcript");
  });
  expect(vi.mocked(updateMeetingProcess)).toHaveBeenCalledTimes(1);
  expect(markSummaryCancelled).toHaveBeenCalled();
  expect(notifySummaryDone).not.toHaveBeenCalled();
});

it("refuses a second summary of the same meeting while one is running", async () => {
  const meeting = mockMeeting({ id: "busy" });
  vi.mocked(requestSummary).mockReturnValue(new Promise(() => {}));
  const { result } = renderHook(() => useSummarize());
  act(() => {
    void result.current(meeting, "Transcript");
  });
  await vi.waitFor(() => expect(requestSummary).toHaveBeenCalledTimes(1));
  await act(async () => {
    await result.current(meeting, "Transcript");
  });
  expect(requestSummary).toHaveBeenCalledTimes(1);
  expect(toast.info).toHaveBeenCalledWith("Đang tóm tắt cuộc họp này. Vui lòng đợi kết quả.");
});

it("shows a report the server already saved without waiting for the browser's database connection", async () => {
  const meeting = mockMeeting({ id: "saved", status: "completed" });
  vi.mocked(requestSummary).mockResolvedValue({ summary: "Server report", saved: true });
  vi.mocked(readSummaryOwner).mockReturnValue(new Promise(() => {}));
  const onResult = vi.fn();
  const { result } = renderHook(() => useSummarize(undefined, onResult));
  await act(async () => {
    await result.current(meeting, "Transcript");
  });
  expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ status: "completed", summary: "Server report" }));
  expect(updateMeetingProcess).toHaveBeenCalledTimes(1);
  expect(notifySummaryDone).toHaveBeenCalledWith(meeting, expect.any(String));
  expect(getSummaryJob(meeting.id)).toBeUndefined();
});

it("does not mark the meeting failed when the connection drops but the server saves the report", async () => {
  const meeting = mockMeeting({ id: "dropped", status: "completed" });
  vi.mocked(requestSummary).mockRejectedValue(new TypeError("Failed to fetch"));
  vi.mocked(waitForServerSummary).mockResolvedValue("done");
  const { result } = renderHook(() => useSummarize());
  await act(async () => {
    await result.current(meeting, "Transcript");
  });
  expect(updateMeetingProcess).toHaveBeenCalledTimes(1);
  expect(toast.error).not.toHaveBeenCalled();
  expect(notifySummaryDone).toHaveBeenCalledWith(meeting, expect.any(String));
});
