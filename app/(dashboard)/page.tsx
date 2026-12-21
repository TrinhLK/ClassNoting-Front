"use client";
import { useState, useCallback, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import DashboardState from "../components/DashboardState";
import DriveImportModal from "../components/DriveImportModal";
import {
  seedInitialData,
  Meeting,
  updateMeetingProcess,
  saveMeeting,
  getMeetingById,
} from "../lib/db";
import { MEETING_STATUS } from "../lib/constants";
import { uploadAudioToFirebase, startTranscriptionJob } from "../lib/api";
import { useAuth } from "../context/AuthContext";
import { useGlobalUI } from "../context/GlobalUIProvider";
import { deleteFieldValue } from "../lib/utils/firestore";
import { useMinuteBalance } from "../hooks/useMinuteBalance";
import { LOW_BALANCE_MS } from "../lib/minute-plan";
import Link from "next/link";
import { snapshotMeetingForReprocess } from "../lib/reprocessBackup";
import { readOwnerMeetingView, startOpeningMeeting } from "../lib/db/owner-meeting-view";

export default function DashboardPage() {
  const { user } = useAuth();
  const minutes = useMinuteBalance();
  const { toast } = useGlobalUI();
  const router = useRouter();
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [isDriveModalOpen, setIsDriveModalOpen] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const submittingRetries = useRef(new Set<string>());

  const prefetchMeeting = useCallback((meeting: Meeting) => {
    if (user && user.uid === meeting.userId) {
      void import("./meeting/[id]/MeetingDetail").catch(() => {});
      void import("../components/Meeting/SummaryPanel").catch(() => {});
      if (meeting.status !== MEETING_STATUS.DRAFT) {
        void readOwnerMeetingView(user, meeting.id, false, { contentPaged: meeting.contentPaged }).catch(() => {});
      }
    }
  }, [user]);

  const triggerRefresh = useCallback(() => {
    setRefreshSignal((prev) => prev + 1);
  }, []);

  useEffect(() => {
    const handler = () => triggerRefresh();
    window.addEventListener('dashboard-refresh', handler);
    return () => window.removeEventListener('dashboard-refresh', handler);
  }, [triggerRefresh]);

  const handleFileUpload = useCallback(
    async (file: File, language: "vi" | "en" = "vi", title?: string, objectives?: string) => {
      if (!user) {
        toast.error("Vui lòng đăng nhập!");
        return;
      }
      const tempId = crypto.randomUUID();
      setUploadProgress(0);
      try {
        const url = await uploadAudioToFirebase(file, user.uid, (progress) => {
          setUploadProgress(progress);
        });
        setUploadProgress(null);
        const jobId = await startTranscriptionJob(url, language);

        const newMeeting: Meeting = {
          id: tempId,
          userId: user.uid,
          jobId: jobId,
          jobStartedAt: Date.now(),
          title: title?.trim() || file.name.replace(/\.[^/.]+$/, ""),
          createdAt: Date.now(),
          duration: 0,
          audioUrl: url,
          segments: [],
          speakers: [],
          status: MEETING_STATUS.TRANSCRIBING,
          isDeleted: false,
          language: language,
          objectives: objectives?.trim() || undefined,
        };

        await saveMeeting(newMeeting);
        toast.success("Đã gửi yêu cầu xử lý! Hệ thống sẽ tự động cập nhật.");
        triggerRefresh();
      } catch (error) {
        console.error("Lỗi upload:", error);
        toast.error("Có lỗi xảy ra: " + (error as Error).message);
        setUploadProgress(null);
      }
    },
    [user, toast, triggerRefresh]
  );

  const handleStartDemo = useCallback(async () => {
    if (!user) return;
    await seedInitialData(user.uid);
    triggerRefresh();
    toast.success("Đã tạo dữ liệu mẫu!");
  }, [user, triggerRefresh, toast]);

  const handleReprocess = useCallback(
    async (meeting: Meeting) => {
      if (!user) return toast.error("Vui lòng đăng nhập!");
      if (submittingRetries.current.has(meeting.id)) return;
      submittingRetries.current.add(meeting.id);
      try {
        const full = await getMeetingById(meeting.id);
        if (!full?.audioUrl || full.userId !== user.uid || full.isDeleted) {
          toast.error("Không tìm thấy bản ghi âm để xử lý lại.");
          return;
        }
        toast.info("Đang gửi lệnh xử lý lại...");
        const newJobId = await startTranscriptionJob(
          full.audioUrl,
          full.language ?? "vi",
          { enhanceAudio: true }
        );
        // Keep the previous version available even after a successful replacement.
        if (!snapshotMeetingForReprocess(full)) {
          toast.warning("Không lưu được bản sao lưu, vẫn tiếp tục xử lý lại.");
        }
        await updateMeetingProcess(meeting.id, {
          status: MEETING_STATUS.TRANSCRIBING,
          jobId: newJobId,
          jobStartedAt: Date.now(),
          errorMessage: deleteFieldValue(),
        });
        triggerRefresh();
        toast.success("Đã bắt đầu xử lý lại!");
      } catch (e) {
        console.error(e);
        toast.error("Lỗi khi xử lý lại: " + (e as Error).message);
      } finally {
        submittingRetries.current.delete(meeting.id);
      }
    },
    [user, toast, triggerRefresh]
  );

  return (
    <>
      {minutes && !minutes.unlimited && minutes.freeMs + minutes.paidMs <= LOW_BALANCE_MS && (
        <div role="status" className="mx-4 mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
          {minutes.freeMs + minutes.paidMs > 0 ? `Còn khoảng ${Math.ceil((minutes.freeMs + minutes.paidMs) / 60_000)} phút ghi âm.` : "Bạn đã hết phút ghi âm."}
          <Link className="ml-2 font-semibold underline" href="/settings#minutes">Xem số dư hoặc mua thêm</Link>
        </div>
      )}
      <DashboardState
        refreshSignal={refreshSignal}
        onImport={handleFileUpload}
        onUseSample={handleStartDemo}
        onLive={(lang, title, objectives) => {
          const params = new URLSearchParams();
          if (lang) params.set("lang", lang);
          if (title) params.set("title", title);
          if (objectives) params.set("objectives", objectives);
          router.push(`/live?${params.toString()}`);
        }}
        onPrefetchMeeting={prefetchMeeting}
        onOpenMeeting={(m) => {
          startOpeningMeeting(m);
          prefetchMeeting(m);
          router.push(`/meeting/${encodeURIComponent(m.id)}`);
        }}
        onReprocess={handleReprocess}
        onOpenDrive={() => setIsDriveModalOpen(true)}
      />

      <DriveImportModal
        isOpen={isDriveModalOpen}
        onClose={() => setIsDriveModalOpen(false)}
        onImportSuccess={triggerRefresh}
      />

      {uploadProgress !== null && (
        <div className="fixed bottom-6 right-6 md:bottom-8 md:right-8 z-[100] animate-in slide-in-from-bottom-5 fade-in duration-300">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-100 w-72 md:w-80 p-5">
            <div className="flex items-center gap-4 mb-3">
              <div className="w-8 h-8 flex-shrink-0 border-2 border-indigo-100 border-t-indigo-600 rounded-full animate-spin" />
              <div className="flex-1">
                <h3 className="text-slate-800 font-bold text-sm">Đang tải file lên...</h3>
                <p className="text-slate-500 text-xs">Vui lòng không tắt trang</p>
              </div>
              <div className="text-sm font-bold text-indigo-600">{uploadProgress}%</div>
            </div>
            <div className="w-full bg-slate-100 rounded-full h-2 overflow-hidden shadow-inner">
              <div
                className="bg-gradient-to-r from-indigo-500 to-indigo-600 h-full transition-all duration-300 rounded-full"
                style={{ width: `${uploadProgress}%` }}
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
