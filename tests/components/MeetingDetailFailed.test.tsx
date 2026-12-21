import { beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { mockMeeting } from "@/tests/helpers/fixtures";
import { MEETING_STATUS } from "@/app/lib/constants";
import { snapshotMeetingForReprocess } from "@/app/lib/reprocessBackup";
import MeetingDetailState from "@/app/components/MeetingDetailState";
import { beginSummaryJob, endSummaryJob } from "@/app/lib/summary-jobs";

const toastSuccess = vi.fn();
const toastError = vi.fn();
const updateMeetingProcessMock = vi.fn(async () => {});

vi.mock("@/app/context/GlobalUIProvider", () => ({
  useGlobalUI: () => ({
    toast: { success: toastSuccess, error: toastError, info: vi.fn(), warning: vi.fn() },
    confirm: vi.fn(async () => true),
  }),
}));

vi.mock("@/app/hooks/useMinuteBalance", () => ({ useMinuteBalance: () => null }));
vi.mock("@/app/hooks/useMeetingDetail", () => ({
  useMeetingDetail: (initialMeeting: { id: string }) => {
    const [activeTab, setActiveTab] = useState("transcript");
    return {
      meeting: initialMeeting,
      setMeeting: vi.fn(),
      showTemplateModal: false,
      setShowTemplateModal: vi.fn(),
      activeTab,
      setActiveTab,
      filteredSpeakerId: null,
      setFilteredSpeakerId: vi.fn(),
      handleShare: vi.fn(),
      handleSummarizeRequest: vi.fn(),
    };
  },
}));

vi.mock("@/app/hooks/useAudioPlayer", () => ({
  useAudioPlayer: () => ({
    audioRef: { current: null },
    isPlaying: false,
    currentTime: 0,
    duration: 0,
    playbackRate: 1,
    setCurrentTime: vi.fn(),
    setDuration: vi.fn(),
    togglePlay: vi.fn(),
    seekTo: vi.fn(),
    skipTime: vi.fn(),
    togglePlaybackRate: vi.fn(),
    formatTime: (s: number) => `00:${String(Math.floor(s)).padStart(2, "0")}`,
  }),
}));

vi.mock("@/app/hooks/useExport", () => ({
  useExport: () => ({
    exportTxt: vi.fn(),
    exportDocx: vi.fn(),
    exportPdf: vi.fn(),
    downloadAudio: vi.fn(),
  }),
}));

vi.mock("@/app/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/lib/db")>();
  return { ...actual, updateMeetingProcess: (...args: unknown[]) => updateMeetingProcessMock(...args) };
});

vi.mock("@/app/components/Meeting/Header", () => ({
  default: ({ locked }: { locked?: boolean }) => <div data-testid="meeting-header" data-locked={String(!!locked)} />,
}));
vi.mock("@/app/components/Meeting/AudioPlayer", () => ({ default: () => <div data-testid="meeting-audio" /> }));
vi.mock("@/app/components/Meeting/SummaryPanel", () => ({ default: () => <div data-testid="summary-panel" /> }));
vi.mock("@/app/components/Meeting/SpeakerFilter", () => ({ default: () => <div data-testid="speaker-filter" /> }));
vi.mock("@/app/components/Meeting/RefinementControl", () => ({
  default: ({ disabled }: { disabled?: boolean }) => <div data-testid="refinement" data-disabled={String(!!disabled)} />,
}));
const cancelSummaryMock = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/app/lib/summary-cancel", () => ({ cancelSummary: cancelSummaryMock }));
vi.mock("@/app/components/TranscriptRow", () => ({ default: () => <div data-testid="transcript-row" /> }));
vi.mock("@/app/components/TemplateManagerModal", () => ({ default: () => null }));
vi.mock("@/app/components/DocsFillModal", () => ({ default: () => null }));

const baseProps = {
  audioSrc: "",
  onBack: vi.fn(),
  onEdit: vi.fn(),
};

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
});

it("shows the saved chat and the 42-person roster on both sets of tabs", async () => {
  const user = userEvent.setup();
  const participants = Array.from({ length: 42 }, (_, i) => ({ id: `p${i}`, name: `Người ${i + 1}` }));
  const meeting = mockMeeting({
    source: "extension",
    participants,
    chatMessages: [{ id: "c1", sender: "An", text: "Câu hỏi cuối cuộc họp", timestamp: Date.now() }],
  });
  render(<MeetingDetailState meeting={meeting} {...baseProps} />);
  const chats = screen.getAllByRole("button", { name: "Bình luận (1)" });
  const rosters = screen.getAllByRole("button", { name: "Người tham gia (42)" });
  expect(chats).toHaveLength(2);
  expect(rosters).toHaveLength(2);
  expect(screen.getAllByTestId("transcript-row").length).toBeGreaterThan(0);
  expect(screen.queryByText("Câu hỏi cuối cuộc họp")).toBeNull();
  await user.click(chats[0]);
  expect(screen.getByText("Câu hỏi cuối cuộc họp")).toBeTruthy();
  expect(screen.queryByTestId("transcript-row")).toBeNull();
  await user.click(rosters[0]);
  expect(screen.queryByRole("rowheader", { name: "Người 42" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Trang sau" }));
  expect(screen.getByRole("rowheader", { name: "Người 42" })).toBeTruthy();
});

it("shows the shared participant report in read-only mode", async () => {
  const user = userEvent.setup();
  const createdAt = 1700000000000;
  render(<MeetingDetailState meeting={mockMeeting({ createdAt })} {...baseProps} isReadOnly sharedAttendance={[
    { name: "Lan", observedSeconds: 500, firstSeen: 0, lastSeen: 500000, commentCount: 2, speakingSeconds: 90, comments: [
      { text: "Câu hỏi thứ hai", timestamp: createdAt + 125000 },
      { text: "Câu hỏi đầu tiên", timestamp: createdAt + 75000 },
    ] },
    { name: "Minh", observedSeconds: 240, firstSeen: 0, lastSeen: 240000, commentCount: 0, speakingSeconds: null },
  ]} />);
  await user.click(screen.getAllByRole("button", { name: "Người tham gia (2)" })[0]);
  expect(screen.getByRole("rowheader", { name: "Lan" })).toBeInTheDocument();
  expect(screen.getByRole("cell", { name: "00:01:30" })).toBeInTheDocument();
  expect(screen.getByRole("cell", { name: "Chưa xác định" })).toBeInTheDocument();
  const count = screen.getByRole("button", { name: "2 bình luận của Lan" });
  await user.click(count);
  expect(screen.getAllByRole("listitem").map(item => item.textContent)).toEqual([
    "Phút 01:15Câu hỏi đầu tiên",
    "Phút 02:05Câu hỏi thứ hai",
  ]);

  const names = () => screen.getAllByRole("rowheader").map(row => row.textContent);
  const comments = screen.getByRole("button", { name: "Bình luận", exact: true });
  await user.click(comments);
  expect(names()).toEqual(["Minh", "Lan"]);
  expect(screen.getByRole("columnheader", { name: "Bình luận" })).toHaveAttribute("aria-sort", "ascending");
  expect(count).toHaveAttribute("aria-expanded", "true");
  await user.click(comments);
  expect(names()).toEqual(["Lan", "Minh"]);
  await user.click(count);
  expect(screen.queryByText("Câu hỏi đầu tiên")).not.toBeInTheDocument();
});

describe("MeetingDetailState failed banner + restore", () => {
  it("hiện banner lỗi với errorMessage khi FAILED", () => {
    const meeting = mockMeeting({
      status: MEETING_STATUS.FAILED,
      errorMessage: "Job vượt quá thời gian chờ (30 phút).",
    });
    render(<MeetingDetailState meeting={meeting} {...baseProps} />);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText("Xử lý thất bại")).toBeTruthy();
    expect(screen.getByText("Job vượt quá thời gian chờ (30 phút).")).toBeTruthy();
    // Không có backup → không có nút khôi phục.
    expect(screen.queryByText(/Khôi phục bản trước/)).toBeNull();
  });

  it("không hiện banner khi meeting OK", () => {
    const meeting = mockMeeting({ status: MEETING_STATUS.COMPLETED });
    render(<MeetingDetailState meeting={meeting} {...baseProps} />);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("khôi phục bản backup khi bấm nút", async () => {
    const user = userEvent.setup();
    const original = mockMeeting({ status: MEETING_STATUS.COMPLETED, summary: "Tóm tắt cũ" });
    snapshotMeetingForReprocess(original);
    const failed = mockMeeting({
      status: MEETING_STATUS.FAILED,
      errorMessage: "RunPod FAILED",
      segments: [],
      summary: undefined,
    });
    render(<MeetingDetailState meeting={failed} {...baseProps} />);
    await user.click(screen.getByText(/Khôi phục bản trước/));
    expect(updateMeetingProcessMock).toHaveBeenCalledWith(
      failed.id,
      expect.objectContaining({
        status: MEETING_STATUS.COMPLETED,
        summary: "Tóm tắt cũ",
      })
    );
    expect(toastSuccess).toHaveBeenCalledWith("Đã khôi phục bản trước khi xử lý lại.");
  });
});

describe("MeetingDetailState while a summary runs", () => {
  it("locks editing and offers cancel when the saved meeting is being summarized", async () => {
    const user = userEvent.setup();
    const meeting = mockMeeting({
      status: MEETING_STATUS.SUMMARIZING,
      summaryProgress: { operationId: "op-1", stage: "generating", startedAt: Date.now(), updatedAt: Date.now() },
    });
    render(<MeetingDetailState meeting={meeting} {...baseProps} />);
    expect(screen.getByTestId("meeting-header").dataset.locked).toBe("true");
    expect(screen.getByTestId("refinement").dataset.disabled).toBe("true");
    expect(screen.getByRole("note").textContent).toContain("tạm khoá chỉnh sửa");
    await user.click(screen.getByRole("button", { name: "Huỷ" }));
    expect(cancelSummaryMock).toHaveBeenCalledWith(expect.objectContaining({ id: meeting.id }));
  });

  it("shows processing the moment this tab starts a summary, before the server knows", () => {
    const meeting = mockMeeting({ id: "local-job", status: MEETING_STATUS.COMPLETED, summary: "Cũ" });
    const job = beginSummaryJob(meeting.id, "Mẫu B")!;
    try {
      render(<MeetingDetailState meeting={meeting} {...baseProps} />);
      expect(screen.getByRole("status").textContent).toBe("Chuẩn bị nội dung");
      expect(screen.getByText("Mẫu: Mẫu B")).toBeTruthy();
      expect(screen.getByTestId("meeting-header").dataset.locked).toBe("true");
    } finally {
      endSummaryJob(job);
    }
  });

  it("leaves a finished or cancelled meeting editable", () => {
    const meeting = mockMeeting({
      status: MEETING_STATUS.COMPLETED,
      summaryProgress: { operationId: "op-2", stage: "cancelled", startedAt: 1, updatedAt: 2 },
    });
    render(<MeetingDetailState meeting={meeting} {...baseProps} />);
    expect(screen.getByTestId("meeting-header").dataset.locked).toBe("false");
    expect(screen.getByText("Đã huỷ tóm tắt")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Huỷ" })).toBeNull();
  });
});
