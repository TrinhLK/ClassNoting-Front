"use client";
import { useCallback } from "react";
import type { MeetingTemplate } from "../lib/templates";
import { summaryTemplateVersion } from "../lib/summary-template-spec";
import { type Meeting, saveMeeting } from "../lib/db";
import { MEETING_STATUS } from "../lib/constants";
import { uploadAudioToFirebase, requestSummary } from "../lib/api";
import { useAuth } from "../context/AuthContext";
import { useGlobalUI } from "../context/GlobalUIProvider";
import { meetingAiSessionId } from "../lib/ai-session";
import type { MinuteBalance } from "../lib/minute-plan";
import { PREMIUM_REQUIRED } from "../lib/minute-plan";
import { saveClientSummaryFailure } from "../lib/meeting-issues-client";
import { minuteRequest } from "../lib/minute-client";

const activeSummaries = new Set<string>();

export function useSummarize(onRefresh?: () => void) {
  const { user } = useAuth();
  const { toast } = useGlobalUI();

  return useCallback(async (meeting: Meeting, template?: MeetingTemplate, detailed?: boolean) => {
    if (!user || meeting.userId !== user.uid) {
      toast.error("Vui lòng đăng nhập đúng tài khoản sở hữu cuộc họp.");
      return;
    }
    const operationKey = `${user.uid}:${meeting.id}`;
    if (activeSummaries.has(operationKey)) {
      toast.info("Đang tóm tắt cuộc họp này. Vui lòng đợi kết quả.");
      return;
    }
    activeSummaries.add(operationKey);
    let syncingDraft = false;
    try {
      const selection = template ? { id: template.id, custom: !!template.isCustom,
        ...(template.isCustom ? { version: await summaryTemplateVersion(template) } : {}) } : undefined;
      if (meeting.status === MEETING_STATUS.DRAFT) {
        const { balance } = await minuteRequest<{ balance: MinuteBalance }>("/api/minutes");
        if (!balance.canUsePremium) {
          toast.error(PREMIUM_REQUIRED);
          void saveClientSummaryFailure(user, meeting, "PREMIUM_MINUTES_REQUIRED");
          return;
        }
        syncingDraft = true;
        toast.info("Đang đồng bộ bản nháp lên Cloud trước khi tóm tắt...");
        const { getDraftFull } = await import("../lib/indexedDB");
        const draft = await getDraftFull(meeting.id);
        if (!draft || draft.meta.userId !== user.uid) throw new Error("Không tìm thấy bản nháp trên thiết bị.");
        // Avoid overwriting a report saved by a previous click or a second tab.
        const { readSavedMeeting } = await import("../lib/db/dashboard-meetings");
        const sync = async () => {
          const saved = await readSavedMeeting(meeting.id).catch(error => {
            if ((error as { code?: string }).code === "permission-denied") return undefined;
            throw error;
          });
          if (saved) return;
          const file = new File([draft.audioBlob], `${draft.meta.title}.webm`, { type: "audio/webm" });
          const audioUrl = await uploadAudioToFirebase(file, user.uid);
          await saveMeeting({ ...draft.meta, audioUrl, recordingDraftId: meeting.id, status: MEETING_STATUS.TRANSCRIBED });
        };
        if (navigator.locks) await navigator.locks.request(`summary-draft:${operationKey}`, sync);
        else await sync();
        syncingDraft = false;
      }
      const summary = await requestSummary(meetingAiSessionId("summary", meeting.id), crypto.randomUUID(), selection, ...(detailed ? [true] : []));
      if (summary?.includes("**Bản nhanh chỉ gồm trích đoạn")) {
        toast.info("Đã lưu bản nhanh theo mẫu. Bản này chỉ gồm trích đoạn từ cuộc họp.");
        return;
      }
      toast.success("Đã tóm tắt xong cuộc họp!");
    } catch (error) {
      const failure = error as { code?: string; message?: string; name?: string; noticeSaved?: boolean };
      if (failure.code === "AI_MEETING_BUSY") toast.info(failure.message || "Cuộc họp đang được tóm tắt.");
      else {
        toast.error(failure.message || "Không thể tạo biên bản. Vui lòng thử lại.");
        if (!failure.noticeSaved && failure.code !== "AI_MEETING_FORBIDDEN") {
          const code = syncingDraft ? "SUMMARY_DRAFT_SYNC_FAILED"
            : failure.name === "AbortError" || failure.name === "TimeoutError" ? "SUMMARY_TIMEOUT"
            : failure.code === "AI_USAGE_LIMIT" ? "AI_USAGE_LIMIT"
            : failure instanceof TypeError ? "SUMMARY_NETWORK_ERROR" : "SUMMARY_START_FAILED";
          void saveClientSummaryFailure(user, meeting, code);
        }
      }
    } finally {
      activeSummaries.delete(operationKey);
      onRefresh?.();
    }
  }, [user, toast, onRefresh]);
}
