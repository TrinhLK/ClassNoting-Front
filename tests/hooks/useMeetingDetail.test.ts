import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { mockMeeting, mockSegment, mockSpeaker } from "@/tests/helpers/fixtures";

const checkMeetingPremiumMock = vi.fn(async () => ({ ok: true, token: "share-token-xyz" }));

vi.mock("@/app/lib/minute-client", () => ({
  checkMeetingPremium: (...args: unknown[]) => checkMeetingPremiumMock(...args),
}));

import { useMeetingDetail } from "@/app/hooks/useMeetingDetail";
import type { MeetingTemplate } from "@/app/lib/templates";

describe("useMeetingDetail — share + summarize hook", () => {
  beforeEach(() => {
    checkMeetingPremiumMock.mockReset();
    checkMeetingPremiumMock.mockResolvedValue({ ok: true, token: "share-token-xyz" });
  });

  it("khởi tạo state từ initialMeeting", () => {
    const meeting = mockMeeting({ title: "Test Meeting" });
    const { result } = renderHook(() => useMeetingDetail(meeting));

    expect(result.current.meeting.title).toBe("Test Meeting");
    expect(result.current.activeTab).toBe("transcript");
    expect(result.current.showTemplateModal).toBe(false);
    expect(result.current.filteredSpeakerId).toBeNull();
  });

  describe("handleShare", () => {
    it("copy share URL với shareToken đã có sẵn", async () => {
      const writeTextMock = vi.fn(async () => "");
      const clipboardSpy = vi
        .spyOn(navigator, "clipboard", "get")
        .mockReturnValue({ writeText: writeTextMock } as any);

      checkMeetingPremiumMock.mockResolvedValueOnce({ ok: true, token: "existing-token" });
      const meeting = mockMeeting({ shareToken: "existing-token" });
      const toast = { success: vi.fn(), info: vi.fn(), error: vi.fn() };

      const { result } = renderHook(() => useMeetingDetail(meeting, undefined, undefined, toast));

      await act(async () => {
        await result.current.handleShare();
      });

      expect(checkMeetingPremiumMock).toHaveBeenCalledWith(meeting.id, "share");
      expect(writeTextMock).toHaveBeenCalledWith(
        expect.stringContaining("/share/existing-token")
      );
      expect(toast.success).toHaveBeenCalled();

      clipboardSpy.mockRestore();
    });

    it("generate shareToken mới khi chưa có", async () => {
      const writeTextMock = vi.fn(async () => "");
      const clipboardSpy = vi
        .spyOn(navigator, "clipboard", "get")
        .mockReturnValue({ writeText: writeTextMock } as any);

      const meeting = mockMeeting({ shareToken: undefined });
      const toast = { success: vi.fn(), info: vi.fn(), error: vi.fn() };

      const { result } = renderHook(() => useMeetingDetail(meeting, undefined, undefined, toast));

      await act(async () => {
        await result.current.handleShare();
      });

      expect(checkMeetingPremiumMock).toHaveBeenCalledWith(meeting.id, "share");
      expect(writeTextMock).toHaveBeenCalledWith(
        expect.stringContaining("/share/share-token-xyz")
      );

      clipboardSpy.mockRestore();
    });

    it("báo lỗi và không copy link khi generateShareToken fail", async () => {
      checkMeetingPremiumMock.mockRejectedValueOnce(new Error("DB down"));

      const writeTextMock = vi.fn(async () => "");
      const clipboardSpy = vi
        .spyOn(navigator, "clipboard", "get")
        .mockReturnValue({ writeText: writeTextMock } as any);

      const meeting = mockMeeting({ id: "fallback-id", shareToken: undefined });
      const toast = { success: vi.fn(), info: vi.fn(), error: vi.fn() };

      const { result } = renderHook(() => useMeetingDetail(meeting, undefined, undefined, toast));

      await act(async () => {
        await result.current.handleShare();
      });

      expect(writeTextMock).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalled();

      clipboardSpy.mockRestore();
    });

    it("hoạt động khi không có toast callback", async () => {
      const writeTextMock = vi.fn(async () => "");
      const clipboardSpy = vi
        .spyOn(navigator, "clipboard", "get")
        .mockReturnValue({ writeText: writeTextMock } as any);

      const meeting = mockMeeting();
      const { result } = renderHook(() => useMeetingDetail(meeting));

      await act(async () => {
        await result.current.handleShare();
      });

      expect(writeTextMock).toHaveBeenCalled();
      clipboardSpy.mockRestore();
    });
  });

  describe("handleSummarizeRequest", () => {
    const template: MeetingTemplate = {
      id: "tpl_1",
      name: "Mẫu tóm tắt chuẩn",
      structure: "## Tổng quan\n## Kết luận",
      isDefault: false,
    };

    it("không gọi onSummarize khi callback không được truyền", () => {
      const meeting = mockMeeting();
      const { result } = renderHook(() => useMeetingDetail(meeting));

      act(() => {
        result.current.handleSummarizeRequest(template);
      });

      expect(result.current.showTemplateModal).toBe(false);
    });

    it("passes the selected template and leaves transcript retrieval to the server", () => {
      const meeting = mockMeeting({ segments: [mockSegment({ text: "Meeting source" })] });
      const onSummarize = vi.fn();
      const { result } = renderHook(() => useMeetingDetail(meeting, onSummarize));
      act(() => { result.current.handleSummarizeRequest(template); });
      expect(onSummarize).toHaveBeenCalledExactlyOnceWith(meeting, template);
    });

    it("đóng template modal và gọi onBack sau summarize", () => {
      const meeting = mockMeeting();
      const onSummarize = vi.fn();
      const onBack = vi.fn();
      const toast = { success: vi.fn(), info: vi.fn(), error: vi.fn() };

      const { result } = renderHook(() =>
        useMeetingDetail(meeting, onSummarize, onBack, toast)
      );

      act(() => {
        result.current.setShowTemplateModal(true);
      });
      expect(result.current.showTemplateModal).toBe(true);

      act(() => {
        result.current.handleSummarizeRequest(template);
      });

      expect(result.current.showTemplateModal).toBe(false);
      expect(onBack).toHaveBeenCalledTimes(1);
      expect(toast.info).toHaveBeenCalled();
    });
  });
});
