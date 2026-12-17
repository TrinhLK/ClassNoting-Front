"use client";
import React, { useEffect, useState, useRef, useCallback, useMemo } from "react";
import { useSearchParams } from "next/navigation";
import { useDashboardMeetings, type DraftBackup } from "../hooks/useDashboardMeetings";
import { readSavedMeeting } from "../lib/db/dashboard-meetings";
import Link from "next/link";
import { Puzzle } from "lucide-react";
import {
  Meeting,
  toggleTrashMeeting,
  deleteMeetingPermanent,
  updateMeetingTitle,
} from "../lib/db";
import { useGlobalUI } from "../context/GlobalUIProvider";
import { useAuth } from "../context/AuthContext";
import RecordSetupModal from "./Dashboard/RecordSetupModal";
import Header from "./Dashboard/Header";
import LiveSessionManager from "./Dashboard/LiveSessionManager";
import ExtLiveBanner from "./Dashboard/ExtLiveBanner";
import QuickStartGuide from "./Dashboard/QuickStartGuide";
import MeetingListView from "./Dashboard/MeetingListView";
import { MEETING_STATUS } from "../lib/constants";
import { meetingExtensionSessionId } from "../lib/meeting-extension";
import { saveExtensionRecording } from "../lib/extension-recording-client";
import Modal from "./ui/Modal";
type DashboardTab = "all" | "trash";

const generateUniqueLiveTitle = (
  existingMeetings: Meeting[],
  baseDate: Date = new Date()
): string => {
  const base = `Cuộc họp trực tiếp ${baseDate.toLocaleDateString("vi-VN")}`;
  const suffixRegex = /^(.+) \((\d+)\)$/;
  const exactMatches: string[] = [];
  let maxSuffix = 0;

  for (const m of existingMeetings) {
    if (m.title === base) {
      exactMatches.push(m.title);
      continue;
    }
    const match = m.title.match(suffixRegex);
    if (match && match[1] === base) {
      const n = parseInt(match[2], 10);
      if (Number.isFinite(n) && n > maxSuffix) maxSuffix = n;
    }
  }

  if (exactMatches.length === 0 && maxSuffix === 0) return base;
  return `${base} (${maxSuffix + 1})`;
};

export default function DashboardState({
  onImport,
  onLive,
  onUseSample,
  onOpenMeeting,
  onPrefetchMeeting,
  refreshSignal,
  onReprocess,
  onOpenDrive
}: {
  onImport: (file: File, language: "vi" | "en", title?: string, objectives?: string) => Promise<void>;
  onLive: (language: "vi" | "en", title?: string, objectives?: string) => void;
  onUseSample: () => void;
  onOpenMeeting: (m: Meeting) => void;
  onPrefetchMeeting?: (m: Meeting) => void;
  onReprocess: (m: Meeting) => void;
  onOpenDrive: () => void;
  refreshSignal: number;
}) {
  const { user } = useAuth();
  const { toast, confirm } = useGlobalUI();
  const searchParams = useSearchParams();
  const [isFinalizing, setIsFinalizing] = useState<string | null>(null);
  const [draftToLink, setDraftToLink] = useState<Meeting | null>(null);
  const [activityMeetings, setActivityMeetings] = useState<Meeting[]>([]);
  const currentTab = (searchParams.get("tab") === "trash" ? "trash" : "all") as DashboardTab;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const meetingListRef = useRef<HTMLElement>(null);
  const [dashboardView, setDashboardView] = useState<"meetings" | "live">("meetings");
  const bulkLock = useRef(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectedFileForUpload, setSelectedFileForUpload] = useState<File | null>(null);
  const [uploadTitle, setUploadTitle] = useState("");
  const [uploadObjectives, setUploadObjectives] = useState("");
  const [uploadLanguageState, setUploadLanguageState] = useState<"vi" | "en">("vi");
  const [showLiveSetupModal, setShowLiveSetupModal] = useState(false);
  const [liveTitle, setLiveTitle] = useState("");
  const [liveObjectives, setLiveObjectives] = useState("");
  const [isUploadLoading, setIsUploadLoading] = useState(false);
  const [isLiveLoading, setIsLiveLoading] = useState(false);
  const [liveLanguageState, setLiveLanguageState] = useState<"vi" | "en">("vi");

  const { meetings, backups, removeBackup, loading, updateTitle, error: loadError, refresh: loadMeetings } =
    useDashboardMeetings(user?.uid, refreshSignal);

  const handleRemoveBackup = async (backup: DraftBackup) => {
    const approved = await confirm({
      title: "Xóa bản nháp trên thiết bị?",
      message: "Bản ghi hoàn thành đã lưu trên tài khoản. Thao tác này xóa bản nháp và audio dự phòng trên trình duyệt này.",
      confirmText: "Xóa bản nháp",
      type: "danger",
    });
    if (!approved) return;
    try {
      if (await removeBackup(backup)) toast.success("Đã xóa bản nháp trên thiết bị.");
      else toast.error("Chưa xác nhận được bản ghi hoàn thành. Vui lòng tải lại và thử lại.");
    } catch {
      toast.error("Không thể xóa bản nháp. Vui lòng kiểm tra kết nối và thử lại.");
    }
  };

  // --- ACTIONS ---
  const handleMoveToTrash = useCallback(async (id: string) => {
    const isConfirmed = await confirm({
      title: "Xóa cuộc họp?",
      message: "Cuộc họp sẽ được chuyển vào thùng rác.",
      confirmText: "Xóa",
      type: "danger",
    });

    if (isConfirmed) {

      const meetingToDelete = meetings.find(m => m.id === id);
      if (meetingToDelete?.status === MEETING_STATUS.DRAFT) {
        const { deleteDraft } = await import("../lib/indexedDB");
        await deleteDraft(id);
        toast.success("Đã xóa bản nháp vĩnh viễn");
        loadMeetings();
        return;
      }

      await toggleTrashMeeting(id, true);
      toast.success("Đã chuyển vào thùng rác");
      loadMeetings();
    }
  }, [meetings, confirm, toast, loadMeetings]);

  const handleRestore = useCallback(async (id: string) => {
    await toggleTrashMeeting(id, false);
    toast.success("Đã khôi phục cuộc họp");
    loadMeetings();
  }, [loadMeetings, toast]);

  const handleDeleteForever = useCallback(async (id: string) => {
    const isConfirmed = await confirm({
      title: "Xóa vĩnh viễn?",
      message: "Hành động này không thể hoàn tác. Bạn chắc chứ?",
      confirmText: "Xóa vĩnh viễn",
      type: "danger",
    });
    if (isConfirmed) {
      // Logic xóa draft also
      const meetingToDelete = meetings.find(m => m.id === id);
      if (meetingToDelete?.status === MEETING_STATUS.DRAFT) {
        const { deleteDraft } = await import("../lib/indexedDB");
        await deleteDraft(id);
      } else {
        await deleteMeetingPermanent(id);
      }
      loadMeetings();
    }
  }, [meetings, confirm, toast, loadMeetings]);

  const saveDraft = useCallback(async (m: Meeting, selectedSessionId?: string) => {
    if (!user || isFinalizing) return;
    try {
      setIsFinalizing(m.id);
      toast.info("Đang đồng bộ bản nháp lên cloud...");

      const { getDraftFull, saveDraftMeta } = await import("../lib/indexedDB");
      const draft = await getDraftFull(m.id);
      if (!draft) {
        toast.error("Không tìm thấy dữ liệu bản nháp!");
        return;
      }
      if (!draft.audioBlob.size && !draft.meta.audioUrl) throw new Error("Bản nháp chưa có audio.");

      const extension = draft.audioBlob.type.startsWith("audio/mp4") ? "m4a" : "webm";
      const file = new File([draft.audioBlob], `${m.title}.${extension}`, { type: draft.audioBlob.type || "audio/webm" });
      const { uploadAudioToFirebase } = await import("../lib/api");
      const cloudUrl = draft.meta.audioUrl ?? await uploadAudioToFirebase(file, user.uid);
      const sessionId = meetingExtensionSessionId(draft.meta) ?? selectedSessionId;
      const metadata = {
        ...draft.meta,
        audioUrl: cloudUrl,
        ...(sessionId ? { source: "extension" as const, extensionSessionId: sessionId } : {}),
      };
      await saveDraftMeta(metadata);

      const finalMeeting: Meeting = {
        ...metadata,
        recordingDraftId: m.id,
        recordingSavedAt: Date.now(),
        status: MEETING_STATUS.COMPLETED,
        jobId: undefined
      };

      if (sessionId) {
        await saveExtensionRecording(sessionId, finalMeeting, await user.getIdToken());
      } else {
        const { saveMeeting } = await import("../lib/db");
        await saveMeeting(finalMeeting);
      }
      setDraftToLink(null);
      toast.success("Đã gửi lên server thành công!");
      loadMeetings();
    } catch (err) {
      console.error(err);
      toast.error("Lỗi gửi lên server! " + (err as Error).message);
    } finally {
      setIsFinalizing(null);
    }
  }, [user, isFinalizing, toast, loadMeetings]);

  const handleFinalizeDraft = async (meeting: Meeting) => {
    if (meetingExtensionSessionId(meeting)) return saveDraft(meeting);
    const candidates = meetings.filter(m => !m.isDeleted && m.status !== MEETING_STATUS.DRAFT
      && !m.audioUrl && !m.duration && meetingExtensionSessionId(m));
    try {
      const records = await Promise.all(candidates.map(candidate => readSavedMeeting(candidate.id)));
      const activity = records.filter(record => record && record.userId === user?.uid && !record.isDeleted
        && !record.audioUrl && !record.duration && !record.segments?.length) as Meeting[];
      if (!activity.length) return saveDraft(meeting);
      setActivityMeetings(activity);
      setDraftToLink(meeting);
    } catch {
      toast.error("Không thể kiểm tra phiên Meet để liên kết. Vui lòng thử lại.");
    }
  };

  const handleRename = useCallback(async (m: Meeting, newTitle: string) => {
    const trimmed = newTitle.trim();
    if (!trimmed || trimmed === m.title) return;
    const previousTitle = m.title;
    updateTitle(m.id, trimmed);
    try {
      if (m.status === MEETING_STATUS.DRAFT) {
        const { getDraftFull, saveDraftMeta } = await import("../lib/indexedDB");
        const draft = await getDraftFull(m.id);
        if (!draft) throw new Error("Không tìm thấy bản nháp");
        await saveDraftMeta({ ...draft.meta, title: trimmed });
      } else {
        await updateMeetingTitle(m.id, trimmed);
      }
      loadMeetings();
      toast.success("Đã đổi tên cuộc họp");
    } catch (err) {
      updateTitle(m.id, previousTitle);
      toast.error("Lỗi đổi tên: " + (err as Error).message);
    }
  }, [toast, updateTitle, loadMeetings]);

  const handleEmptyTrash = useCallback(async () => {
    const isConfirmed = await confirm({
      title: "Dọn dẹp thùng rác?",
      message: "Tất cả cuộc họp trong thùng rác sẽ bị xóa vĩnh viễn. Không thể hoàn tác.",
      confirmText: "Xóa tất cả",
      type: "danger",
    });
    if (isConfirmed) {
      const trashMeetings = meetings.filter(m => m.isDeleted);
      for (const m of trashMeetings) {
        if (m.status === MEETING_STATUS.DRAFT) {
          const { deleteDraft } = await import("../lib/indexedDB");
          await deleteDraft(m.id);
        } else {
          await deleteMeetingPermanent(m.id);
        }
      }
      setSelectedIds([]);
      loadMeetings();
    }
  }, [meetings, confirm, loadMeetings]);

  const deleteSelectedMeetings = useCallback(async (permanent: boolean) => {
    if (bulkLock.current || !selectedIds.length) return;
    const targets = meetings.filter(m => selectedIds.includes(m.id));
    if (!targets.length) return;
    bulkLock.current = true;
    setBulkDeleting(true);
    try {
      const hasDrafts = targets.some(m => m.status === MEETING_STATUS.DRAFT);
      if (!await confirm({
        title: `${permanent ? "Xóa vĩnh viễn" : "Xóa"} ${targets.length} cuộc họp đã chọn?`,
        message: permanent ? "Hành động này không thể hoàn tác." : `Các cuộc họp sẽ được chuyển vào thùng rác.${hasDrafts ? " Bản nháp trên máy sẽ bị xóa vĩnh viễn." : ""}`,
        confirmText: "Xóa", type: "danger",
      })) return;
      const removed = new Set<string>();
      for (let i = 0; i < targets.length; i += 4) {
        await Promise.all(targets.slice(i, i + 4).map(async m => {
          try {
            if (m.status === MEETING_STATUS.DRAFT) {
              const { deleteDraft } = await import("../lib/indexedDB");
              await deleteDraft(m.id);
            } else if (permanent) await deleteMeetingPermanent(m.id);
            else await toggleTrashMeeting(m.id, true);
            removed.add(m.id);
          } catch { /* Preserve failed selections for retry. */ }
        }));
      }
      setSelectedIds(ids => ids.filter(id => !removed.has(id)));
      if (removed.size) toast.success(`Đã xóa ${removed.size} cuộc họp.`);
      const failed = targets.filter(m => !removed.has(m.id));
      if (failed.length) toast.error(`Không thể xóa: ${failed.map(m => m.title).join(", ")}. Vui lòng thử lại.`);
      loadMeetings();
    } finally { bulkLock.current = false; setBulkDeleting(false); }
  }, [selectedIds, meetings, confirm, toast, loadMeetings]);
  const handleDeleteSelected = () => deleteSelectedMeetings(true);
  const handleMoveSelectedToTrash = () => deleteSelectedMeetings(false);

  // --- FILTERING ---
  const filteredMeetings = useMemo(() => meetings.filter((m) => {
    if (currentTab === "trash") return m.isDeleted;
    return !m.isDeleted;
  }), [meetings, currentTab]);

  const toggleSelectAll = useCallback(() => {
    if (selectedIds.length === filteredMeetings.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredMeetings.map(m => m.id));
    }
  }, [selectedIds, filteredMeetings]);

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds(prev =>
      prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]
    );
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedIds([]);
  }, []);

  const openLiveSetup = () => {
    setLiveTitle(generateUniqueLiveTitle(meetings));
    setLiveObjectives("");
    setLiveLanguageState("vi");
    setShowLiveSetupModal(true);
  };

  const onFileSelected = (file: File) => {
    setSelectedFileForUpload(file);
    setUploadTitle(file.name.replace(/\.[^/.]+$/, ""));
    setUploadObjectives("");
    setUploadLanguageState("vi");
  };
  const showMeetings = currentTab === "trash" || dashboardView === "meetings";

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-slate-50">
      <Header currentTab={currentTab} onLive={openLiveSetup} onUpload={() => fileInputRef.current?.click()}
        onOpenDrive={onOpenDrive} />
      <input type="file" ref={fileInputRef} className="hidden" accept="audio/*,video/*" onChange={event => {
        const file = event.target.files?.[0];
        if (file) onFileSelected(file);
      }} />

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-6xl px-4 pb-10 pt-3 sm:px-6 sm:pt-5">
          {currentTab === "all" && (
            <>
              <ExtLiveBanner />
              <div className="mb-1.5 border-b border-slate-200">
                <nav aria-label="Danh mục cuộc họp" className="flex shrink-0 items-center gap-4">
                  <button type="button" aria-pressed={dashboardView === "meetings"} onClick={() => setDashboardView("meetings")}
                    className="min-h-10 border-b-2 border-transparent px-1 text-sm font-semibold text-slate-600 aria-pressed:border-indigo-600 aria-pressed:text-indigo-700">
                    Cuộc họp của tôi
                  </button>
                  <button type="button" aria-pressed={dashboardView === "live"} onClick={() => setDashboardView("live")}
                    className="min-h-10 border-b-2 border-transparent px-1 text-sm font-semibold text-slate-600 aria-pressed:border-indigo-600 aria-pressed:text-indigo-700">
                    Phiên live
                  </button>
                </nav>
              </div>
              {user && (
                <div className="mb-4">
                  <QuickStartGuide key={user.uid} userId={user.uid} compact
                    trailingAction={(
                      <Link href="/extension" className="inline-flex min-h-9 items-center gap-1.5 rounded-md px-1 text-sm font-medium text-slate-600 hover:text-indigo-700">
                        <Puzzle className="size-4" /> <span><span className="hidden sm:inline">Hướng dẫn </span>Extension Meet</span>
                      </Link>
                    )}
                    forceOpen={searchParams.get("forceTour")?.toLowerCase() === "true"}
                    onRecord={openLiveSetup}
                    onViewMeetings={() => {
                      setDashboardView("meetings");
                      requestAnimationFrame(() => {
                        meetingListRef.current?.focus({ preventScroll: true });
                        meetingListRef.current?.scrollIntoView({ block: "start" });
                      });
                    }}
                  />
                </div>
              )}
            </>
          )}

          {showMeetings ? (
            <section ref={meetingListRef} tabIndex={-1} aria-label={currentTab === "all" ? "Cuộc họp của tôi" : "Thùng rác"} className="min-w-0">
              {loadError && <p role="alert" className="mb-4 text-red-600">
                {loadError} <button type="button" onClick={loadMeetings} className="underline">Thử lại</button>
              </p>}
              <fieldset disabled={bulkDeleting} className="min-w-0" aria-busy={bulkDeleting}>
                {bulkDeleting && <p role="status" className="mb-2 text-sm text-slate-500">Đang xử lý xóa cuộc họp…</p>}
                <MeetingListView
                  meetings={filteredMeetings}
                  backups={backups}
                  onRemoveBackup={handleRemoveBackup}
                  currentTab={currentTab}
                  selectedIds={selectedIds}
                  loading={loading && !filteredMeetings.length}
                  isFinalizing={isFinalizing}
                  onToggleSelect={toggleSelect}
                  onToggleSelectAll={toggleSelectAll}
                  onOpenMeeting={onOpenMeeting}
                  onPrefetchMeeting={onPrefetchMeeting}
                  onReprocess={onReprocess}
                  onFinalizeDraft={handleFinalizeDraft}
                  onMoveToTrash={handleMoveToTrash}
                  onRestore={handleRestore}
                  onDeleteForever={handleDeleteForever}
                  onRename={handleRename}
                  onMoveSelectedToTrash={handleMoveSelectedToTrash}
                  onDeleteSelected={handleDeleteSelected}
                  onEmptyTrash={handleEmptyTrash}
                  onClearSelection={clearSelection}
                  onNavigateToUpload={() => fileInputRef.current?.click()}
                  onNavigateToLive={openLiveSetup}
                />
              </fieldset>
            </section>
          ) : <LiveSessionManager refreshSignal={refreshSignal} />}
        </div>
      </div>

      <RecordSetupModal
        mode="upload"
        isOpen={!!selectedFileForUpload}
        selectedFile={selectedFileForUpload}
        defaultTitle={uploadTitle}
        defaultObjectives={uploadObjectives}
        defaultLanguage={uploadLanguageState}
        loading={isUploadLoading}
        onTitleChange={setUploadTitle}
        onObjectivesChange={setUploadObjectives}
        onLanguageChange={setUploadLanguageState}
        onConfirm={async () => {
          setIsUploadLoading(true);
          try {
            if (selectedFileForUpload) {
              await onImport(selectedFileForUpload, uploadLanguageState, uploadTitle, uploadObjectives);
            }
          } finally {
            setIsUploadLoading(false);
          }
          setSelectedFileForUpload(null);
          if (fileInputRef.current) fileInputRef.current.value = "";
        }}
        onCancel={() => {
          setSelectedFileForUpload(null);
          if (fileInputRef.current) fileInputRef.current.value = "";
        }}
      />
      <RecordSetupModal
        mode="live"
        isOpen={showLiveSetupModal}
        defaultTitle={liveTitle}
        defaultObjectives={liveObjectives}
        defaultLanguage={liveLanguageState}
        loading={isLiveLoading}
        onTitleChange={setLiveTitle}
        onObjectivesChange={setLiveObjectives}
        onLanguageChange={setLiveLanguageState}
        onConfirm={async () => {
          setIsLiveLoading(true);
          try {
            await onLive(liveLanguageState, liveTitle, liveObjectives);
          } finally {
            setIsLiveLoading(false);
          }
          setShowLiveSetupModal(false);
        }}
        onCancel={() => setShowLiveSetupModal(false)}
      />
      <Modal
        isOpen={!!draftToLink}
        title="Lưu bản ghi"
        description="Nếu bản nháp thuộc một phiên Meet bên dưới, hãy chọn phiên đó để gộp audio, bình luận và người tham gia."
        onClose={() => { if (!isFinalizing) setDraftToLink(null); }}
        footer={draftToLink && (
          <button type="button" disabled={!!isFinalizing} onClick={() => void saveDraft(draftToLink)}
            className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium disabled:opacity-50">
            Lưu thành bản ghi riêng
          </button>
        )}
      >
        {draftToLink && <ul className="space-y-2">
          {activityMeetings.map(meeting => (
            <li key={meeting.id}>
              <button type="button" disabled={!!isFinalizing}
                onClick={() => void saveDraft(draftToLink, meetingExtensionSessionId(meeting))}
                className="w-full rounded-lg border border-slate-200 px-4 py-3 text-left text-sm hover:border-indigo-400 disabled:opacity-50">
                <span className="block font-semibold">{meeting.title}</span>
                <span className="text-slate-500">{new Date(meeting.createdAt).toLocaleString("vi-VN")} · Gộp vào phiên này</span>
              </button>
            </li>
          ))}
        </ul>}
      </Modal>
    </div>
  );
}
