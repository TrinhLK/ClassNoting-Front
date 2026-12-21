"use client";
import { meetingEvidence } from "../lib/meeting-evidence";
import { useState, useCallback, useEffect } from "react";
import type { Meeting } from "../lib/db";
import { checkMeetingPremium } from "../lib/minute-client";
import type { MeetingTemplate } from "../lib/templates";
import { meetingTemplateInstruction } from "../lib/templates";

export type MeetingTab = "transcript" | "summary" | "chat" | "participants";

export function useMeetingDetail(
  initialMeeting: Meeting,
  onSummarize?: (m: Meeting, text: string, structure?: string, wordTemplate?: MeetingTemplate) => void,
  onBack?: () => void,
  toast?: { success: (m: string) => void; info: (m: string) => void; error: (m: string) => void },
  loadFullMeeting?: (meeting: Meeting) => Promise<Meeting>,
) {
  const [meeting, setMeeting] = useState(initialMeeting);
  useEffect(() => {
    setMeeting(current => ({ ...current, status: initialMeeting.status,
      summaryProgress: initialMeeting.summaryProgress, summary: initialMeeting.summary,
      errorMessage: initialMeeting.errorMessage }));
  }, [initialMeeting.status, initialMeeting.summaryProgress, initialMeeting.summary, initialMeeting.errorMessage]);
  const { participants, attendanceObservations, chatMessages, chatStats } = initialMeeting;
  useEffect(() => {
    setMeeting(current => ({ ...current, participants, attendanceObservations, chatMessages, chatStats }));
  }, [participants, attendanceObservations, chatMessages, chatStats]);
  const [showTemplateModal, setShowTemplateModal] = useState(false);
  const [activeTab, setActiveTab] = useState<MeetingTab>("transcript");
  const [filteredSpeakerId, setFilteredSpeakerId] = useState<string | null>(null);

  const handleShare = useCallback(async (includeAttendance?: boolean) => {
    try {
      const { token } = includeAttendance === undefined
        ? await checkMeetingPremium(meeting.id, "share")
        : await checkMeetingPremium(meeting.id, "share", includeAttendance);
      if (!token) throw new Error("Không tạo được link chia sẻ.");
      const url = `${window.location.origin}/share/${token}`;
      await navigator.clipboard.writeText(url);
      toast?.success("Đã copy link chia sẻ.");
    } catch (error) {
      toast?.error(error instanceof Error ? error.message : "Không thể tạo link chia sẻ.");
    }
  }, [meeting, toast]);

  const handleSummarizeRequest = useCallback(async (template: MeetingTemplate) => {
    if (!onSummarize) return;
    setShowTemplateModal(false);
    try {
      const full = loadFullMeeting ? await loadFullMeeting(meeting) : meeting;
      const fullText = meetingEvidence(full, { includeEvidenceIds: false });
      onSummarize(full, fullText, meetingTemplateInstruction(template), template);
      toast?.info(`Đang tóm tắt theo mẫu: ${template.name}...`);
      onBack?.();
    } catch (error) {
      toast?.error(error instanceof Error ? error.message : "Không thể tải đầy đủ nội dung cuộc họp");
    }
  }, [meeting, onSummarize, toast, onBack, loadFullMeeting]);

  return {
    meeting,
    setMeeting,
    showTemplateModal,
    setShowTemplateModal,
    activeTab,
    setActiveTab,
    filteredSpeakerId,
    setFilteredSpeakerId,
    handleShare,
    handleSummarizeRequest,
  };
}
