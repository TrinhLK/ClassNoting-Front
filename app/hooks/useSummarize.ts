"use client";
import { useCallback } from "react";
import type { MeetingTemplate } from "../lib/templates";
import { Meeting, updateMeetingProcess } from "../lib/db";
import { MEETING_STATUS } from "../lib/constants";
import { uploadAudioToFirebase, requestSummary } from "../lib/api";
import { useAuth } from "../context/AuthContext";
import { useGlobalUI } from "../context/GlobalUIProvider";
import { meetingAiSessionId } from "../lib/ai-session";
import type { MinuteBalance } from "../lib/minute-plan";
import { PREMIUM_REQUIRED } from "../lib/minute-plan";
import { saveClientSummaryFailure } from "../lib/meeting-issues-client";
import { minuteRequest } from "../lib/minute-client";
import { isBalanceEmpty, needsGeminiKey } from "../lib/ai-errors";
import { deleteFieldValue } from "../lib/utils/firestore";
import { beginSummaryJob, endSummaryJob, getSummaryJob, type SummaryJob } from "../lib/summary-jobs";
import { markSummaryCancelled, readSummaryOwner } from "../lib/summary-cancel";
import { askSummaryNotifications, notifySummaryDone } from "../lib/summary-notify";
import { waitForServerSummary } from "../lib/summary-wait";

// Requests already sent for a job, so a second click cannot start the same job twice.
const runningJobs = new Set<string>();
const DEFAULT_TEMPLATE = "Họp Tổng Quát (Mặc định)";
const refreshDashboard = () => {
  if (typeof window !== "undefined") window.dispatchEvent(new Event("dashboard-refresh"));
};

/** The status a meeting returns to if this summary is cancelled. */
function statusBeforeSummary(meeting: Meeting) {
  if (meeting.status === MEETING_STATUS.DRAFT) return MEETING_STATUS.TRANSCRIBED;
  if (meeting.status === MEETING_STATUS.SUMMARIZING) {
    return meeting.summary?.trim() ? MEETING_STATUS.COMPLETED : MEETING_STATUS.TRANSCRIBED;
  }
  return meeting.status;
}

export type SummaryResult = Pick<Meeting, "status" | "summary" | "summaryProgress" | "summaryNeedsReview" | "errorMessage" | "summaryWordTemplate" | "summaryDocx">;

/** `onResult` receives the report as soon as it arrives, before the meeting is read again. */
export function useSummarize(onRefresh?: () => void, onResult?: (result: SummaryResult) => void) {
  const { user } = useAuth();
  const { toast } = useGlobalUI();

  return useCallback(async (
    meeting: Meeting,
    transcriptText: string,
    templateStructure?: string,
    wordTemplate?: MeetingTemplate
  ) => {
    // The meeting screen opens the job when the template is picked; other callers open it here.
    const job: SummaryJob | undefined = getSummaryJob(meeting.id)
      ?? beginSummaryJob(meeting.id, wordTemplate?.name || DEFAULT_TEMPLATE);
    if (!job || runningJobs.has(job.operationId)) {
      toast.info("Đang tóm tắt cuộc họp này. Vui lòng đợi kết quả.");
      return;
    }
    runningJobs.add(job.operationId);
    askSummaryNotifications();
    const { signal } = job.controller;
    const isDraft = meeting.status === MEETING_STATUS.DRAFT;
    const meetingId = meeting.id;
    const { operationId, startedAt, templateName } = job;
    const previousStatus = statusBeforeSummary(meeting);
    const progress = (stage: import('../lib/summary-progress').SummaryStage) => ({
      operationId, stage, startedAt, updatedAt: Date.now(), templateName, previousStatus,
    });
    const cancelled = async () => {
      await markSummaryCancelled(meetingId, operationId, previousStatus).catch(() => {});
      toast.info("Đã huỷ tóm tắt.");
    };

    try {
    try {
      const { balance } = await minuteRequest<{ balance: MinuteBalance }>("/api/minutes");
      if (signal.aborted) return void await cancelled();
      if (!balance.canUsePremium) {
        toast.error(PREMIUM_REQUIRED);
        if (user) void saveClientSummaryFailure(user, meeting, "PREMIUM_MINUTES_REQUIRED");
        return;
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Không kiểm tra được số dư phút.");
      return;
    }

    if (isDraft) {
      toast.info("Đang đồng bộ bản nháp lên Cloud trước khi tóm tắt...");
      try {
        const { getDraftFull } = await import("../lib/indexedDB");
        const draftFull = await getDraftFull(meetingId);
        if (draftFull) {
          const file = new File(
            [draftFull.audioBlob],
            `${draftFull.meta.title}.webm`,
            { type: "audio/webm" }
          );
          const url = await uploadAudioToFirebase(file, user?.uid || "");

          const finalMeeting = {
            ...draftFull.meta,
            audioUrl: url,
            recordingDraftId: meetingId,
            status: MEETING_STATUS.SUMMARIZING,
            summaryProgress: progress('preparing'),
            jobId: undefined,
          };
          const { saveMeeting } = await import("../lib/db");
          await saveMeeting(finalMeeting);
        }
      } catch (err) {
        toast.error("Lỗi đồng bộ bản nháp: " + (err as Error).message);
        if (user) void saveClientSummaryFailure(user, meeting, "SUMMARY_DRAFT_SYNC_FAILED");
        return;
      }
    } else {
      await updateMeetingProcess(meetingId, { status: MEETING_STATUS.SUMMARIZING, summaryProgress: progress('preparing') });
    }
    // Cancelled while the "processing" state was being saved: put the meeting back.
    if (signal.aborted) return void await cancelled();

    onRefresh?.();
    refreshDashboard();

    let received = false;
    try {
      const { summary, saved } = await requestSummary(
        transcriptText,
        meetingAiSessionId("summary", meetingId),
        templateStructure,
        meeting.objectives,
        meeting.createdAt,
        meeting.duration,
        operationId,
        signal,
        { wordSource: wordTemplate?.wordSource, recordingSaved: isDraft },
      );
      received = true;
      const show = () => onResult?.({
        status: MEETING_STATUS.COMPLETED, summary, summaryProgress: progress('completed'), summaryNeedsReview: false,
        errorMessage: undefined, summaryWordTemplate: wordTemplate?.wordSource, summaryDocx: undefined,
      });
      if (saved) {
        show();
        notifySummaryDone(meeting, operationId);
        return;
      }

      // Another tab may have cancelled or replaced this run while the AI was writing.
      // If that check itself fails, keep the result rather than lose it.
      const current = await readSummaryOwner(meetingId).catch(() => undefined);
      if (signal.aborted || (current && (current.operationId !== operationId || current.stage === "cancelled"))) {
        return void await cancelled();
      }

      show();
      await updateMeetingProcess(meetingId, {
        status: MEETING_STATUS.COMPLETED,
        ...(isDraft ? { recordingSavedAt: Date.now() } : {}),
        summaryProgress: progress('completed'),
        summary: summary,
        summaryWordTemplate: wordTemplate?.wordSource || deleteFieldValue(),
        summaryDocx: deleteFieldValue(),
        summaryNeedsReview: false,
        errorMessage: deleteFieldValue<string>(),
      });

      notifySummaryDone(meeting);
    } catch (error: any) {
      if (signal.aborted || error.code === "SUMMARY_CANCELLED") {
        await cancelled();
        return;
      }
      if (error.code === "AI_MEETING_BUSY" || error.status === 409) {
        toast.info(error.message || "Cuộc họp đang được xử lý. Vui lòng đợi kết quả.");
        return;
      }
      // No answer from the server: it may still be writing, or may have saved the report already.
      if (user && !error.status && !received) {
        const outcome = await waitForServerSummary(user, meetingId, job, signal);
        if (outcome === "done") {
          notifySummaryDone(meeting, operationId);
          return;
        }
        if (outcome === "cancelled") {
          await cancelled();
          return;
        }
      }
      console.error("[summarize] failed:", {
        meetingId,
        status: error.status,
        message: error.message,
        name: error.name,
        stack: error.stack,
      });

      await updateMeetingProcess(meetingId, {
        status: !isDraft && meeting.summary?.trim() ? MEETING_STATUS.COMPLETED
          : [402, 409].includes(error.status) && !isDraft ? previousStatus : MEETING_STATUS.FAILED,
        errorMessage: error.message,
        summaryProgress: progress('failed'),
      });

      let userMessage: string;
      if (error.status === 429) {
        userMessage = "Đang quá tải (429). Đợi 30 giây rồi thử lại.";
      } else if (error.status === 400) {
        userMessage = "Transcript trống hoặc không hợp lệ. Không thể tóm tắt.";
      } else if (error.status === 503 || error.status === 502 || error.status === 504) {
        userMessage = error.message || "Server AI tạm thời không khả dụng. Thử lại sau ít phút.";
      } else if (error.name === "AbortError") {
        userMessage = "Quá thời gian chờ (7 phút). Mạng chậm hoặc model bận. Thử lại sau.";
      } else if (typeof navigator !== "undefined" && !navigator.onLine) {
        userMessage = "Mất kết nối mạng. Kiểm tra và thử lại.";
      } else {
        userMessage = `Lỗi tóm tắt: ${error.message}`;
      }
      // postGemini already showed this reason with a button to link a Gemini key.
      if (!needsGeminiKey(error)) toast.error(userMessage);
      // Ghi lỗi vào thông báo của cuộc họp (chuông thông báo + báo lỗi cho admin).
      if (user) {
        const code = error.name === "AbortError" || error.name === "TimeoutError" ? "SUMMARY_TIMEOUT"
          : isBalanceEmpty(error) ? error.code as "AI_BALANCE_EMPTY" | "PERSONAL_AI_BALANCE_EMPTY"
          : error.status === 429 ? "AI_USAGE_LIMIT"
          : error instanceof TypeError || (typeof navigator !== "undefined" && !navigator.onLine) ? "SUMMARY_NETWORK_ERROR"
          : "SUMMARY_START_FAILED";
        void saveClientSummaryFailure(user, meeting, code);
      }
    } finally {
      onRefresh?.();
    }
    } finally {
      runningJobs.delete(operationId);
      endSummaryJob(job);
      refreshDashboard();
    }
  }, [user, toast, onRefresh, onResult]);
}
