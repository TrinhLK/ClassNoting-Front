"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { completeSpeakers } from "../lib/speakers";
import RefinementControl from "./Meeting/RefinementControl";
import SummaryProgress from "./Meeting/SummaryProgress";
import { Sparkles, FileText as FileIcon, Share2, AlignLeft, MessageSquare, AlertTriangle, History, Users } from "lucide-react";
import { Meeting, saveMeeting, updateMeetingProcess } from "../lib/db";
import type { Segment, Speaker } from "../lib/db";
import { MEETING_STATUS } from "../lib/constants";
import { getReprocessBackup, clearReprocessBackup } from "../lib/reprocessBackup";
import { deleteFieldValue } from "../lib/utils/firestore";
import { useGlobalUI } from "../context/GlobalUIProvider";
import { useMeetingDetail, type MeetingTab } from "../hooks/useMeetingDetail";
import { useAudioPlayer } from "../hooks/useAudioPlayer";
import { useExport } from "../hooks/useExport";
import { useMinuteBalance } from "../hooks/useMinuteBalance";
import { checkMeetingPremium, getShareAttendanceSetting } from "../lib/minute-client";
import { PREMIUM_REQUIRED } from "../lib/minute-plan";
import Link from "next/link";
import dynamic from "next/dynamic";
import TranscriptRow from "./TranscriptRow";
import TabSwitcher from "./Meeting/TabSwitcher";
import ChatPanel from "./Meeting/ChatPanel";
import AttendancePanel from "./Meeting/AttendancePanel";
import SpeakerFilter from "./Meeting/SpeakerFilter";
import MeetingHeader from "./Meeting/Header";
import MeetingAudioPlayer from "./Meeting/AudioPlayer";
import type { MeetingTemplate } from "../lib/templates";
import { meetingExtensionSessionId } from "../lib/meeting-extension";
import { summarizeParticipants, type ParticipantSummary } from "../lib/reports/participant-report";
import Modal from "./ui/Modal";
import Button from "./ui/Button";
import { SHARED_TRANSCRIPT_WINDOW } from "../lib/shared-playback";
import { findTranscriptTarget } from "../lib/transcript-jump";
import type { SharedPlaybackControls } from "../hooks/useSharedPlayback";
import { useSummaryJob, withSummaryJob } from "../lib/summary-jobs";
import { isSummaryRunning } from "../lib/summary-progress";
import { cancelSummary } from "../lib/summary-cancel";

const TemplateManagerModal = dynamic(() => import("./TemplateManagerModal"));
const DocsFillModal = dynamic(() => import("./DocsFillModal"));
const SummaryPanel = dynamic(() => import("./Meeting/SummaryPanel"));

export default function MeetingDetailState({
  meeting: initialMeeting,
  audioSrc,
  onBack,
  onEdit,
  onSummarize,
  sharedAttendance,
  sharedPlayback: paging,
  loadFullMeeting,
  isReadOnly = false
}: {
  meeting: Meeting,
  audioSrc: string,
  onBack: () => void,
  onEdit: () => void,
  onSummarize?: (meeting: Meeting, text: string, templateStructure?: string, wordTemplate?: MeetingTemplate) => void,
  sharedAttendance?: ParticipantSummary[];
  sharedPlayback?: SharedPlaybackControls;
  loadFullMeeting?: (meeting: Meeting) => Promise<Meeting>;
  isReadOnly?: boolean;
}) {
  const { toast } = useGlobalUI();
  const minuteBalance = useMinuteBalance();
  // Show premium actions at once; each one checks the balance on the server when used.
  const canUsePremium = !isReadOnly && minuteBalance?.canUsePremium !== false;
  const [showDocsFill, setShowDocsFill] = useState(false);
  const [shareSettingsOpen, setShareSettingsOpen] = useState(false);
  const [includeAttendance, setIncludeAttendance] = useState<boolean | null>(null);
  const [hasReprocessBackup, setHasReprocessBackup] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [hasFullTranscript, setHasFullTranscript] = useState(false);
  const sharedPlayback = hasFullTranscript ? undefined : paging;
  const readFullMeeting = hasFullTranscript ? undefined : loadFullMeeting;

  const {
    meeting, setMeeting,
    showTemplateModal, setShowTemplateModal,
    activeTab, setActiveTab,
    filteredSpeakerId, setFilteredSpeakerId,
    handleShare,
    handleSummarizeRequest,
  } = useMeetingDetail(initialMeeting, onSummarize, onBack, toast, readFullMeeting);

  // While a summary runs (from this tab, another tab or before a reload) nothing can be edited.
  const summaryJob = useSummaryJob(isReadOnly ? undefined : meeting.id);
  const shownMeeting = withSummaryJob(meeting, summaryJob);
  const locked = !isReadOnly && isSummaryRunning(shownMeeting);
  const cancelRunningSummary = useCallback(async () => {
    try {
      await cancelSummary(shownMeeting);
    } catch {
      toast.error("Không huỷ được tóm tắt. Vui lòng thử lại.");
    }
  }, [shownMeeting, toast]);

  useEffect(() => {
    setHasReprocessBackup(getReprocessBackup(initialMeeting.id) !== null);
  }, [initialMeeting.id, meeting.status]);

  const handleRestoreBackup = useCallback(async () => {
    const backup = getReprocessBackup(initialMeeting.id);
    if (!backup) {
      toast.error("Không tìm thấy bản sao lưu trên trình duyệt này.");
      return;
    }
    setIsRestoring(true);
    try {
      const full = readFullMeeting ? await readFullMeeting(meeting) : meeting;
      const restored: Meeting = {
        ...full,
        segments: backup.segments,
        speakers: backup.speakers,
        summary: backup.summary,
        status: backup.status,
      };
      if (meeting.contentPaged && loadFullMeeting) {
        const { restoreOwnerTranscript } = await import("../lib/db/owner-meeting-view");
        await restoreOwnerTranscript(restored);
      } else await updateMeetingProcess(meeting.id, {
        segments: backup.segments,
        speakers: backup.speakers,
        summary: backup.summary ?? deleteFieldValue<string | undefined>(),
        errorMessage: deleteFieldValue<string | undefined>(),
        jobId: deleteFieldValue<string | undefined>(),
        status: backup.status,
      });
      clearReprocessBackup(meeting.id);
      setMeeting(restored);
      setHasFullTranscript(true);
      setHasReprocessBackup(false);
      toast.success("Đã khôi phục bản trước khi xử lý lại.");
    } catch (err) {
      toast.error("Khôi phục thất bại: " + (err as Error).message);
    } finally {
      setIsRestoring(false);
    }
  }, [initialMeeting.id, meeting, setMeeting, toast, readFullMeeting, loadFullMeeting]);

  const {
    audioRef, isPlaying, currentTime, duration, playbackRate,
    setCurrentTime, setDuration,
    togglePlay, seekTo, togglePlaybackRate, formatTime,
  } = useAudioPlayer(meeting.duration || 0);

  const { exportParticipants, exportTxt, exportDocx, exportPdf, downloadAudio } = useExport(meeting, toast, audioSrc, readFullMeeting);

  const guardExport = (action: () => void | Promise<void>) => async () => {
    try {
      await checkMeetingPremium(meeting.id, "export");
      await action();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : PREMIUM_REQUIRED);
    }
  };

  const formatDate = useCallback((ts: number) => new Date(ts).toLocaleDateString("vi-VN"), []);
  const formatDuration = useCallback((sec: number) => formatTime(sec), [formatTime]);

  const segments = (sharedPlayback ? sharedPlayback.transcript?.data?.segments : meeting.segments) ?? [];
  const speakers = useMemo(() => completeSpeakers(meeting.speakers || [], segments), [meeting.speakers, segments]);
  const chatMessages = (sharedPlayback ? sharedPlayback.chat?.data?.chatMessages : meeting.chatMessages) ?? [];

  const filteredSegments = filteredSpeakerId
    ? segments.filter((s: Segment) => s.speakerId === filteredSpeakerId)
    : segments;

  const isExtensionMeeting = meeting.source === "extension" || Boolean(meetingExtensionSessionId(meeting));
  const showChatTab = (!isReadOnly && isExtensionMeeting) || (sharedPlayback
    ? sharedPlayback.chatCount !== 0 : chatMessages.length > 0);
  const chatCount = sharedPlayback && !sharedPlayback.chat?.data ? sharedPlayback.chatCount : chatMessages.length;
  const pagedAttendance = sharedPlayback?.attendance?.data;
  const usesPaging = !!sharedPlayback;
  const attendance = useMemo(() => usesPaging || isReadOnly
    ? pagedAttendance?.sharedAttendance ?? sharedAttendance ?? []
    : summarizeParticipants(meeting),
  [isReadOnly, usesPaging, pagedAttendance, sharedAttendance, meeting]);
  const participantCount = sharedPlayback && !sharedPlayback.attendance?.data ? sharedPlayback.participantCount : attendance.length;
  const showChatPanel = showChatTab && activeTab === "chat";
  const hasAttendance = participantCount !== 0 || (!isReadOnly && isExtensionMeeting);
  const showAttendancePanel = hasAttendance && activeTab === "participants";
  const contentPane = useRef<HTMLDivElement>(null);
  const lastPlaybackPage = useRef(0);
  const prefetchedPage = useRef(-1);

  useEffect(() => {
    if (sharedPlayback?.page !== undefined) contentPane.current?.scrollTo({ top: 0 });
  }, [sharedPlayback?.page, activeTab]);

  // Summary timestamp the user clicked. Its page may still be loading, so the target is
  // resolved here and the effect below scrolls to it once, when the word is on screen.
  const [jump, setJump] = useState<{ time: number; highlight: boolean } | null>(null);
  const pendingJump = useRef(false);
  const jumpReady = !!jump && (!sharedPlayback
    || (sharedPlayback.page === pageForTime(jump.time) && sharedPlayback.transcript?.status === "ready"));
  const jumpTarget = jumpReady ? findTranscriptTarget(segments, jump.time) : null;
  const jumpHighlighted = !!jumpTarget && !!jump?.highlight && !isPlaying;

  useEffect(() => {
    if (!jumpTarget || !pendingJump.current) return;
    if (filteredSpeakerId && jumpTarget.segment.speakerId !== filteredSpeakerId) {
      setFilteredSpeakerId(null);
      return;
    }
    const pane = contentPane.current;
    const row = pane?.querySelector(`[data-segment-id="${CSS.escape(jumpTarget.segment.id)}"]`);
    if (!pane || !row) return;
    pendingJump.current = false;
    // Edited rows have no per-word elements; aim at the row instead.
    const target = (row.querySelectorAll("[data-word-start]")[jumpTarget.wordIndex] ?? row).getBoundingClientRect();
    const view = pane.getBoundingClientRect();
    pane.scrollTo({ top: pane.scrollTop + target.top - view.top - Math.max(0, view.height - target.height) / 2 });
  });

  function clearJumpHighlight() {
    setJump(current => current && { ...current, highlight: false });
  }

  function togglePlayback() {
    clearJumpHighlight();
    togglePlay();
  }

  function seekByUser(time: number) {
    pendingJump.current = false;
    setJump(null);
    seekInTranscript(time);
  }

  function selectTab(tab: MeetingTab) {
    setActiveTab(tab);
    if (tab === "chat") sharedPlayback?.loadChat();
    if (tab === "participants") sharedPlayback?.loadAttendance();
  }

  function pageForTime(time: number) {
    return sharedPlayback
      ? Math.min(sharedPlayback.pageCount - 1, Math.floor(Math.max(0, time) / SHARED_TRANSCRIPT_WINDOW))
      : 0;
  }

  function seekInTranscript(time: number) {
    seekTo(time);
    // Audio that has not loaded yet reports no time change, so move the slider here.
    setCurrentTime(time);
    if (!sharedPlayback) return;
    const page = pageForTime(time);
    lastPlaybackPage.current = page;
    sharedPlayback.selectPage(page);
  }

  function updatePlaybackTime() {
    if (!audioRef.current) return;
    const time = audioRef.current.currentTime;
    setCurrentTime(time);
    if (!sharedPlayback) return;
    const page = pageForTime(time);
    if (page !== lastPlaybackPage.current) {
      lastPlaybackPage.current = page;
      sharedPlayback.selectPage(page);
    }
    const nextPage = page + 1;
    if (nextPage !== prefetchedPage.current && nextPage < sharedPlayback.pageCount
      && nextPage * SHARED_TRANSCRIPT_WINDOW - time <= 30) {
      prefetchedPage.current = nextPage;
      sharedPlayback.prefetchPage(nextPage);
    }
  }

  const openShare = async () => {
    if (participantCount === 0 && !isExtensionMeeting) return handleShare();
    setIncludeAttendance(null);
    setShareSettingsOpen(true);
    try {
      const setting = await getShareAttendanceSetting(meeting.id);
      setIncludeAttendance(setting.includeAttendance);
    } catch (error) {
      setShareSettingsOpen(false);
      toast.error(error instanceof Error ? error.message : "Không thể tải tùy chọn chia sẻ.");
    }
  };

  const getActiveSpeakerId = (seg: Segment) => {
    const currentSpeaker = speakers.find((s: Speaker) => s.id === seg.speakerId) || speakers[0];
    return currentSpeaker;
  };

  const getActiveWordIndex = (seg: Segment) => {
    if (!isPlaying || !seg.words) return -1;
    return seg.words.findIndex((w: any) => currentTime >= w.start && currentTime <= (w.end + 0.15));
  };

  function handleScrollToSegment(time: number) {
    // Keep the play state: paused audio stays paused, playing audio goes on from the new time.
    pendingJump.current = true;
    setJump({ time, highlight: true });
    seekInTranscript(time);
    selectTab("transcript");
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 max-w-full flex-col bg-slate-50 font-sans text-slate-900">
      {!isReadOnly && <RefinementControl meeting={meeting} disabled={locked} onUpdate={updated => {
        setMeeting(updated);
        setHasFullTranscript(true);
      }} />}
      <Modal
        isOpen={shareSettingsOpen}
        title="Chia sẻ cuộc họp"
        onClose={() => setShareSettingsOpen(false)}
        footer={<Button disabled={includeAttendance === null} onClick={() => {
          if (includeAttendance === null) return;
          setShareSettingsOpen(false);
          void handleShare(includeAttendance);
        }}>Sao chép link</Button>}
      >
        <label className="flex items-start gap-3 text-sm font-medium text-slate-900">
          <input type="checkbox" className="mt-1" disabled={includeAttendance === null} checked={includeAttendance === true}
            onChange={event => setIncludeAttendance(event.target.checked)} />
          <span>Kèm danh sách người tham gia và số liệu</span>
        </label>
        <p className="mt-2 text-sm text-slate-600">Người có link sẽ xem được tên, thời gian có mặt, số bình luận và thời lượng phát biểu đã nhận diện nếu bật tùy chọn này.</p>
      </Modal>
      <MeetingHeader
        meeting={shownMeeting}
        isReadOnly={isReadOnly}
        locked={locked}
        canUsePremium={canUsePremium}
        showTemplateBtn={!!onSummarize}
        onBack={onBack}
        onEdit={onEdit}
        onOpenTemplateModal={() => setShowTemplateModal(true)}
        onOpenDocsFill={() => setShowDocsFill(true)}
        onShare={openShare}
        onDownloadAudio={guardExport(downloadAudio)}
        onExportParticipants={guardExport(exportParticipants)}
        onExportTxt={guardExport(exportTxt)}
        onExportDocx={guardExport(exportDocx)}
        onExportPdf={guardExport(exportPdf)}
        formatDate={formatDate}
        formatDuration={formatDuration}
      />

      {!isReadOnly && <div className="mx-3 shrink-0 md:mx-8">
        <SummaryProgress meeting={shownMeeting} compactCompleted onCancel={locked ? cancelRunningSummary : undefined} />
        {locked && <p role="note" className="mt-1 text-xs text-slate-600">
          Cuộc họp đang được tóm tắt nên tạm khoá chỉnh sửa. Bạn vẫn có thể xem, nghe và tải xuống.
        </p>}
      </div>}
      {!isReadOnly && meeting.summaryNeedsReview && meeting.summary && (
        <p className="mx-4 md:mx-8 mt-2 text-sm text-amber-700">
          Biên bản hiện tại được tạo trước lần cập nhật transcript hoặc người nói. Hãy tóm tắt lại để đồng bộ nội dung.
        </p>
      )}
      {meeting.status === MEETING_STATUS.FAILED && (
        <div className="mx-4 md:mx-8 mt-4 p-4 bg-red-50 border border-red-200 rounded-xl flex items-start gap-3 shrink-0" role="alert">
          <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-bold text-red-800">Xử lý thất bại</p>
            {meeting.errorMessage && (
              <p className="text-sm text-red-700 mt-1 break-words">{meeting.errorMessage}</p>
            )}
            {hasReprocessBackup && !isReadOnly && (
              <button
                onClick={handleRestoreBackup}
                disabled={isRestoring}
                className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-red-700 bg-white hover:bg-red-100 border border-red-300 rounded-lg transition-colors disabled:opacity-50"
              >
                <History className="w-4 h-4" />
                {isRestoring ? "Đang khôi phục..." : "Khôi phục bản trước khi xử lý lại"}
              </button>
            )}
          </div>
        </div>
      )}

      {!isReadOnly && minuteBalance && !canUsePremium && (
        <p className="mx-4 mt-2 rounded-lg bg-slate-50 p-2 text-sm text-slate-600 md:mx-8">
          Tóm tắt lại, chia sẻ và tải xuống. {PREMIUM_REQUIRED}{" "}
          <Link href="/settings#minutes" className="font-medium text-primary-700 underline">Xem số dư</Link>
        </p>
      )}

      {canUsePremium && (
        <div className="grid min-w-0 shrink-0 grid-cols-2 gap-1.5 border-b border-slate-200 bg-white px-3 py-2 sm:gap-2 md:hidden">
          {!!onSummarize && (
            <button
              onClick={() => setShowTemplateModal(true)}
              disabled={locked}
              title="Tóm tắt lại"
              aria-label="Tóm tắt lại"
              className="flex items-center justify-center gap-1.5 px-2.5 py-2 disabled:cursor-not-allowed disabled:opacity-50 text-orange-700 bg-orange-50 hover:bg-orange-100 active:bg-orange-200 border border-orange-200 rounded-lg text-sm font-medium transition-colors min-w-0"
            >
              <Sparkles className="w-4 h-4 shrink-0" />
              <span className="truncate">Tóm tắt lại</span>
            </button>
          )}
          <button
            onClick={() => setShowDocsFill(true)}
            disabled={locked}
            title="Tạo từ template"
            aria-label="Tạo từ template"
            className="flex items-center justify-center gap-1.5 px-2.5 py-2 disabled:cursor-not-allowed disabled:opacity-50 text-indigo-700 bg-indigo-50 hover:bg-indigo-100 active:bg-indigo-200 border border-indigo-200 rounded-lg text-sm font-medium transition-colors min-w-0"
          >
            <FileIcon className="w-4 h-4 shrink-0" />
            <span className="truncate">Tạo từ template</span>
          </button>
          <button
            onClick={openShare}
            title="Chia sẻ"
            aria-label="Chia sẻ"
            className="col-span-2 flex min-w-0 items-center justify-center gap-1.5 px-2.5 py-2 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 active:bg-emerald-200 border border-emerald-200 rounded-lg text-sm font-medium transition-colors"
          >
            <Share2 className="w-4 h-4 shrink-0" />
            <span>Chia sẻ</span>
          </button>
        </div>
      )}

      <TabSwitcher activeTab={activeTab} onTabChange={selectTab}
        chatCount={showChatTab ? chatCount : undefined}
        participantCount={hasAttendance ? participantCount : undefined} />

      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {/* Transcript / Chat Panel */}
        <div className={`min-h-0 min-w-0 flex-1 flex-col overflow-hidden ${activeTab === "summary" ? "hidden md:flex" : "flex"}`}>
          {(showChatTab || hasAttendance) && (
            <div className="hidden md:flex items-center gap-1 p-2 px-4 bg-white border-b border-slate-200 shrink-0">
              <button
                onClick={() => selectTab("transcript")}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${!showChatPanel && !showAttendancePanel ? "bg-indigo-600 text-white" : "text-slate-500 hover:bg-slate-100"}`}
              >
                <AlignLeft className="w-3.5 h-3.5" /> Nội dung
              </button>
              {showChatTab && <button
                onClick={() => selectTab("chat")}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${showChatPanel ? "bg-emerald-600 text-white" : "text-slate-500 hover:bg-slate-100"}`}
              >
                <MessageSquare className="w-3.5 h-3.5" /> Bình luận{chatCount === null ? "" : ` (${chatCount})`}
              </button>}
              {hasAttendance && <button type="button" onClick={() => selectTab("participants")}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold ${showAttendancePanel ? "bg-indigo-600 text-white" : "text-slate-500 hover:bg-slate-100"}`}
              >
                <Users className="h-3.5 w-3.5" /> Người tham gia{participantCount === null ? "" : ` (${participantCount})`}
              </button>}
            </div>
          )}
          {speakers.length > 0 && !showChatPanel && !showAttendancePanel && (
            <SpeakerFilter
              speakers={speakers}
              filteredSpeakerId={filteredSpeakerId}
              onFilterChange={setFilteredSpeakerId}
            />
          )}

          {!showChatPanel && !showAttendancePanel && sharedPlayback && sharedPlayback.pageCount > 1 && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2 text-sm sm:px-4">
              <label className="flex items-center gap-2 text-slate-700">
                Đoạn
                <select aria-label="Khoảng thời gian transcript" value={sharedPlayback.page}
                  onChange={event => sharedPlayback.selectPage(Number(event.target.value))}
                  className="rounded-md border border-slate-200 bg-white px-2 py-1.5">
                  {Array.from({ length: sharedPlayback.pageCount }, (_, index) => (
                    <option key={index} value={index}>
                      {formatTime(index * SHARED_TRANSCRIPT_WINDOW)} – {formatTime(Math.min(meeting.duration, (index + 1) * SHARED_TRANSCRIPT_WINDOW))}
                    </option>
                  ))}
                </select>
              </label>
              <div className="flex gap-1">
                <Button size="sm" variant="outline" disabled={sharedPlayback.page === 0}
                  onClick={() => sharedPlayback.selectPage(sharedPlayback.page - 1)}>Trước</Button>
                <Button size="sm" variant="outline" disabled={sharedPlayback.page >= sharedPlayback.pageCount - 1}
                  onClick={() => sharedPlayback.selectPage(sharedPlayback.page + 1)}>Tiếp</Button>
              </div>
            </div>
          )}

          <div ref={contentPane} className="min-h-0 min-w-0 flex-1 overflow-y-auto pb-24">
            {showAttendancePanel ? (
              sharedPlayback && sharedPlayback.attendance?.status !== "ready"
                ? <SharedSectionStatus label="danh sách người tham gia" error={sharedPlayback.attendance?.status === "error"} onRetry={sharedPlayback.loadAttendance} />
                : <AttendancePanel key={meeting.id} rows={attendance} startedAt={meeting.createdAt} totalComments={sharedPlayback?.attendance?.data?.totalComments ?? chatMessages.filter(message => message.text.trim()).length} />
            ) : showChatPanel ? (
              sharedPlayback && sharedPlayback.chat?.status !== "ready"
                ? <SharedSectionStatus label="bình luận" error={sharedPlayback.chat?.status === "error"} onRetry={sharedPlayback.loadChat} />
                : <ChatPanel messages={chatMessages} stats={sharedPlayback?.chat?.data?.chatStats ?? meeting.chatStats} />
            ) : sharedPlayback && !sharedPlayback.transcript?.data ? (
              <SharedSectionStatus label="đoạn transcript" error={sharedPlayback.transcript?.status === "error"}
                onRetry={() => sharedPlayback.selectPage(sharedPlayback.page)} />
            ) : (
              <div className="p-3 md:p-8 space-y-2">
                {sharedPlayback && sharedPlayback.transcript?.status !== "ready" && (
                  <SharedSectionStatus label="phần còn lại của đoạn transcript" error={sharedPlayback.transcript?.status === "error"}
                    onRetry={() => sharedPlayback.selectPage(sharedPlayback.page)} />
                )}
                {filteredSegments.length === 0 && (
                  <p className="text-slate-400 text-center py-10">Chưa có nội dung transcript.</p>
                )}
                {filteredSegments.map((seg) => {
                  const currentSpeaker = getActiveSpeakerId(seg);
                  const isActive = currentTime >= seg.start && currentTime <= seg.end;
                  return (
                    <TranscriptRow
                      key={seg.id}
                      segment={seg}
                      speaker={currentSpeaker}
                      allSpeakers={speakers}
                      isActive={isActive}
                      isAudioPlaying={isPlaying}
                      activeWordIndex={getActiveWordIndex(seg)}
                      jumpWordIndex={!jumpHighlighted ? undefined : jumpTarget?.segment.id === seg.id ? jumpTarget.wordIndex : -1}
                      onTogglePlay={togglePlayback}
                      onSeek={seekByUser}
                      onTextChange={() => {}}
                      onRenameSpeaker={isReadOnly || locked ? undefined : async (id, name) => {
                        try {
                          const updated = { ...meeting, speakers: speakers.map(s => s.id === id ? { ...s, name } : s) };
                          if (paging) await updateMeetingProcess(meeting.id, { speakers: updated.speakers });
                          else await saveMeeting(updated);
                          setMeeting(updated);
                          toast.success("Đã lưu tên người nói");
                        } catch {
                          toast.error("Không thể lưu tên người nói. Vui lòng thử lại.");
                        }
                      }}
                      onSpeakerChange={() => {}}
                      onSplit={() => {}}
                      onMerge={() => {}}
                      onAddRow={() => {}}
                      onTimeChange={() => {}}
                    />
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Summary Panel */}
        <SummaryPanel
          meeting={shownMeeting}
          partialTranscript={!!sharedPlayback && (meeting.contentPaged || sharedPlayback.pageCount > 1)}
          isReadOnly={isReadOnly || locked}
          activeTab={activeTab}
          onEdit={onEdit}
          onScrollToSegment={handleScrollToSegment}
        />
      </div>

      {/* Audio Player Footer */}
      <MeetingAudioPlayer
        audioRef={audioRef}
        audioSrc={audioSrc}
        preload="none"
        isPlaying={isPlaying}
        currentTime={currentTime}
        duration={duration}
        playbackRate={playbackRate}
        onTogglePlay={togglePlayback}
        onSkip={seconds => seekByUser(Math.max(0, currentTime + seconds))}
        onRateChange={togglePlaybackRate}
        onSeek={seekByUser}
        onTimeUpdate={updatePlaybackTime}
        onLoadedMetadata={() => {
          if (audioRef.current && Number.isFinite(audioRef.current.duration)) {
            setDuration(audioRef.current.duration);
          }
        }}
        onEnded={() => togglePlay()}
        formatTimeCode={formatTime}
      />

      {showTemplateModal && canUsePremium && !locked && <TemplateManagerModal
        isOpen={showTemplateModal && canUsePremium && !locked}
        onClose={() => setShowTemplateModal(false)}
        onSelectTemplate={(template: MeetingTemplate) => {
          handleSummarizeRequest(template);
          setShowTemplateModal(false);
        }}
        actionText="Sử dụng mẫu này"
        actionIcon="sparkles"
      />}

      {showDocsFill && canUsePremium && !locked && <DocsFillModal
        isOpen={showDocsFill && canUsePremium && !locked}
        onClose={() => setShowDocsFill(false)}
        context={{
          aiMeeting: { kind: "meeting", id: meeting.id },
          summary: meeting.summary || undefined,
          speakers: (meeting.speakers || []).map((s) => s.name),
          objectives: meeting.objectives || undefined,
        }}
      />}
    </div>
  );
}

function SharedSectionStatus({ label, error, onRetry }: { label: string; error: boolean; onRetry: () => void }) {
  return (
    <div role={error ? "alert" : "status"} className="flex flex-wrap items-center gap-2 p-4 text-sm text-slate-600">
      <span>{error ? `Chưa tải được ${label}.` : `Đang tải ${label}…`}</span>
      {error && <Button size="sm" variant="outline" onClick={onRetry}>Thử lại</Button>}
    </div>
  );
}
