import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, act } from "@testing-library/react";
import { mockMeeting } from "@/tests/helpers/fixtures";
import { MEETING_STATUS } from "@/app/lib/constants";

vi.mock("@/app/context/AuthContext", () => ({
  useAuth: vi.fn(),
}));

const finishTranscriptionJobMock = vi.fn<(meeting: { id: string }, jobId: string, updates: Record<string, unknown>) => Promise<boolean>>();
const onSnapshotImpl: ((cb: (meetings: unknown[]) => void) => () => void) = vi.fn();

vi.mock("@/app/lib/db", () => ({
  subscribeToActiveMeetings: (...args: unknown[]) => {
    const cb = args[1] as (meetings: unknown[]) => void;
    return onSnapshotImpl(cb);
  },
  finishTranscriptionJob: (...args: Parameters<typeof finishTranscriptionJobMock>) => finishTranscriptionJobMock(...args),
}));

const checkJobStatusMock = vi.fn();
vi.mock("@/app/lib/api", () => ({
  checkJobStatusOnce: (...args: unknown[]) => checkJobStatusMock(...args),
}));

import { useAuth } from "@/app/context/AuthContext";
import PollingManager from "@/app/components/PollingManager";

describe("PollingManager — timeout 30 phút + status update (bug 1.4, 1.6)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    finishTranscriptionJobMock.mockClear();
    finishTranscriptionJobMock.mockResolvedValue(true);
    checkJobStatusMock.mockReset();
    checkJobStatusMock.mockResolvedValue({ status: "IN_PROGRESS" });
    onSnapshotImpl.mockReset();
    onSnapshotImpl.mockImplementation((cb) => {
      cb([]);
      return () => {};
    });
  });

  const setupActiveJob = (meetingOverrides = {}) => {
    const meeting = mockMeeting({
      jobId: "job_active_1",
      jobStartedAt: Date.now() - 5 * 60 * 1000,
      ...meetingOverrides,
    });

    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: { uid: "user_test_1" },
    });

    onSnapshotImpl.mockImplementation((cb) => {
      cb([meeting]);
      return () => {};
    });
    return meeting;
  };

  const flushAndAdvance = async (ms = 5000) => {
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms + 1000);
    });
  };

  it("mark FAILED khi job > 30 phút (bug 1.4)", async () => {
    const oldMeeting = mockMeeting({
      jobId: "job_old",
      jobStartedAt: Date.now() - 31 * 60 * 1000,
    });

    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: { uid: "user_test_1" },
    });

    onSnapshotImpl.mockImplementation((cb) => {
      cb([oldMeeting]);
      return () => {};
    });

    const onUpdate = vi.fn();
    render(<PollingManager onUpdate={onUpdate} />);
    await flushAndAdvance();

    expect(finishTranscriptionJobMock).toHaveBeenCalled();
    const [savedMeeting, jobId, updates] = finishTranscriptionJobMock.mock.calls[0];
    expect(savedMeeting.id).toBe(oldMeeting.id);
    expect(jobId).toBe(oldMeeting.jobId);
    expect(updates.status).toBe(MEETING_STATUS.FAILED);
    expect(updates.errorMessage).toMatch(/30 phút|timeout|thời gian/i);
  });

  it("mark FAILED khi RunPod trả FAILED status", async () => {
    const meeting = setupActiveJob();
    checkJobStatusMock.mockResolvedValueOnce({ status: "FAILED" });

    const onUpdate = vi.fn();
    render(<PollingManager onUpdate={onUpdate} />);
    await flushAndAdvance();

    expect(finishTranscriptionJobMock).toHaveBeenCalled();
    const [savedMeeting, jobId, updates] = finishTranscriptionJobMock.mock.calls[0];
    expect(savedMeeting.id).toBe(meeting.id);
    expect(jobId).toBe(meeting.jobId);
    expect(updates.status).toBe(MEETING_STATUS.FAILED);
    expect(updates).not.toHaveProperty("jobId");
    expect(updates).not.toHaveProperty("segments");
    expect(updates).not.toHaveProperty("summary");
  });

  it("tiếp tục hỏi sau lỗi kết nối và lưu transcript khi RunPod hoàn thành", async () => {
    const meeting = setupActiveJob({ summary: "Biên bản đã lưu" });
    checkJobStatusMock
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({
        status: "COMPLETED",
        output: { transcript: [{ id: "new", speakerId: "s1", text: "Nội dung mới", start: 0, end: 1 }] },
      });
    const onUpdate = vi.fn();
    render(<PollingManager onUpdate={onUpdate} />);
    await flushAndAdvance();
    expect(finishTranscriptionJobMock).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();

    await flushAndAdvance();
    expect(finishTranscriptionJobMock).toHaveBeenCalledWith(meeting, meeting.jobId, expect.objectContaining({
      status: MEETING_STATUS.TRANSCRIBED,
      segments: [expect.objectContaining({ id: "new" })],
    }));
    expect(finishTranscriptionJobMock.mock.calls[0][2]).not.toHaveProperty("summary");
  });

  it("nhận kết quả hoàn thành cả khi người dùng mở lại sau 30 phút", async () => {
    const meeting = setupActiveJob({ jobStartedAt: Date.now() - 31 * 60 * 1000 });
    checkJobStatusMock.mockResolvedValueOnce({
      status: "COMPLETED",
      output: { transcript: [{ text: "Transcript đã sẵn sàng", start: 0, end: 10 }] },
    });
    render(<PollingManager onUpdate={vi.fn()} />);
    await flushAndAdvance();
    expect(finishTranscriptionJobMock).toHaveBeenCalledWith(meeting, meeting.jobId, expect.objectContaining({
      status: MEETING_STATUS.TRANSCRIBED,
    }));
  });

  it("chỉ gửi một lần hỏi trạng thái khi lần trước còn chờ", async () => {
    setupActiveJob();
    let release!: (value: { status: string }) => void;
    checkJobStatusMock.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    render(<PollingManager onUpdate={vi.fn()} />);
    await flushAndAdvance(20_000);
    expect(checkJobStatusMock).toHaveBeenCalledTimes(1);
    await act(async () => release({ status: "IN_PROGRESS" }));
  });

  it("mark TRANSCRIBED khi RunPod trả COMPLETED có output segments", async () => {
    const meeting = setupActiveJob();
    checkJobStatusMock.mockResolvedValueOnce({
      status: "COMPLETED",
      output: {
        transcript: [
          {
            speaker: "SPEAKER_00",
            text: "xin chào",
            end: 1,
            words: [
              { word: "xin", start: 0, end: 0.5 },
              { word: "chào", start: 0.5, end: 1 },
            ],
          },
        ],
      },
    });

    const onUpdate = vi.fn();
    render(<PollingManager onUpdate={onUpdate} />);
    await flushAndAdvance();

    expect(finishTranscriptionJobMock).toHaveBeenCalled();
    const [savedMeeting, jobId, updates] = finishTranscriptionJobMock.mock.calls[0];
    expect(savedMeeting.id).toBe(meeting.id);
    expect(jobId).toBe(meeting.jobId);
    expect(updates.status).toBe(MEETING_STATUS.TRANSCRIBED);
    expect(updates.segments).toBeInstanceOf(Array);
    expect(updates.speakers).toBeInstanceOf(Array);
  });

  it("mark FAILED khi RunPod trả COMPLETED nhưng output rỗng", async () => {
    const meeting = setupActiveJob();
    checkJobStatusMock.mockResolvedValueOnce({
      status: "COMPLETED",
      output: {},
    });

    const onUpdate = vi.fn();
    render(<PollingManager onUpdate={onUpdate} />);
    await flushAndAdvance();

    expect(finishTranscriptionJobMock).toHaveBeenCalled();
    const [savedMeeting, jobId, updates] = finishTranscriptionJobMock.mock.calls[0];
    expect(savedMeeting.id).toBe(meeting.id);
    expect(jobId).toBe(meeting.jobId);
    expect(updates.status).toBe(MEETING_STATUS.FAILED);
    expect(updates.errorMessage).toMatch(/empty|rỗng/i);
  });

  it("không poll khi không có active job (Phase 4.4 optimization)", async () => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: { uid: "user_test_1" },
    });

    onSnapshotImpl.mockImplementation((cb) => {
      cb([]);
      return () => {};
    });

    const onUpdate = vi.fn();
    render(<PollingManager onUpdate={onUpdate} />);
    await flushAndAdvance();

    expect(checkJobStatusMock).not.toHaveBeenCalled();
  });

  it("không hoạt động khi user chưa login", async () => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({ user: null });

    const onUpdate = vi.fn();
    render(<PollingManager onUpdate={onUpdate} />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });

    expect(checkJobStatusMock).not.toHaveBeenCalled();
    expect(finishTranscriptionJobMock).not.toHaveBeenCalled();
  });
});
