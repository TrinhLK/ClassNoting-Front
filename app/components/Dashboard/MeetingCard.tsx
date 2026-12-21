"use client";
import { useState, useEffect, useRef, type KeyboardEvent } from "react";
import { Calendar, Clock, RotateCcw, Edit3, Trash2, FolderOpen, Loader2, Wand2, Pencil } from "lucide-react";
import type { DraftBackup } from "@/app/hooks/useDashboardMeetings";
import type { Meeting } from "@/app/lib/db";
import { MEETING_STATUS, type MeetingStatus } from "@/app/lib/constants";
import { cn } from "@/app/lib/cn";
import Avatar from "@/app/components/ui/Avatar";
import Badge from "@/app/components/ui/Badge";
import { useSummaryJob, withSummaryJob } from "@/app/lib/summary-jobs";
import { isSummaryRunning } from "@/app/lib/summary-progress";
import { cancelSummary } from "@/app/lib/summary-cancel";
import SummaryProgress from "@/app/components/Meeting/SummaryProgress";
import Tooltip from "@/app/components/ui/Tooltip";

interface MeetingCardProps {
  meeting: Meeting;
  backups?: DraftBackup[];
  onRemoveBackup?: (backup: DraftBackup) => Promise<void>;
  currentTab: "all" | "trash";
  isSelected: boolean;
  isFinalizing: boolean;
  onToggleSelect: () => void;
  onOpen: () => void;
  onPrefetch?: () => void;
  onReprocess: () => void;
  onFinalizeDraft: () => void;
  onMoveToTrash: () => void;
  onRestore: () => void;
  onDeleteForever: () => void;
  onRename?: (newTitle: string) => void | Promise<void>;
}

const formatDuration = (sec: number) => {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
};

const REPROCESS_STATUS: MeetingStatus[] = [
  MEETING_STATUS.COMPLETED, MEETING_STATUS.TRANSCRIBED, MEETING_STATUS.FAILED
];

export default function MeetingCard({
  meeting, backups, onRemoveBackup, currentTab, isSelected, isFinalizing,
  onToggleSelect, onOpen, onPrefetch, onReprocess, onFinalizeDraft,
  onMoveToTrash, onRestore, onDeleteForever, onRename
}: MeetingCardProps) {
  // Show "processing" the moment this tab starts a summary, and keep edits off until it ends.
  const summaryJob = useSummaryJob(meeting.id);
  const shown = withSummaryJob(meeting, summaryJob);
  const summaryRunning = isSummaryRunning(shown);
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(meeting.title);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const prefetchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(prefetchTimer.current), []);

  useEffect(() => {
    if (isEditingTitle && titleInputRef.current) {
      titleInputRef.current.focus();
      titleInputRef.current.select();
    }
  }, [isEditingTitle]);

  const startEditingTitle = () => {
    setTitleDraft(meeting.title);
    setIsEditingTitle(true);
  };

  const commitRename = async () => {
    const trimmed = titleDraft.trim();
    if (!trimmed || trimmed === meeting.title) {
      setIsEditingTitle(false);
      return;
    }
    setIsEditingTitle(false);
    try {
      await onRename?.(trimmed);
    } catch {
      setTitleDraft(meeting.title);
    }
  };

  const cancelRename = () => {
    setIsEditingTitle(false);
  };

  const handleTitleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitRename();
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancelRename();
    }
  };

  const stopCardEvents = (e: React.MouseEvent) => {
    e.stopPropagation();
  };

  const isInteractive: MeetingStatus[] = [
    MEETING_STATUS.TRANSCRIBED, MEETING_STATUS.SUMMARIZING,
    MEETING_STATUS.COMPLETED, MEETING_STATUS.FAILED, MEETING_STATUS.DRAFT
  ];
  const canOpen = isInteractive.some(s => s === meeting.status);

  const avatarKey = meeting.status === MEETING_STATUS.FAILED ? "danger"
    : meeting.status === MEETING_STATUS.COMPLETED ? "success"
    : meeting.status === MEETING_STATUS.TRANSCRIBING ? "warning"
    : "primary";

  const colorMap: Record<string, { bg: string; text: string }> = {
    primary: { bg: "bg-slate-100", text: "text-slate-600" },
    success: { bg: "bg-emerald-100", text: "text-emerald-700" },
    danger:  { bg: "bg-red-100",    text: "text-red-600" },
    warning: { bg: "bg-blue-100",   text: "text-blue-600" },
  };

  return (
    <div
      onClick={() => !isEditingTitle && canOpen && onOpen()}
      onPointerEnter={event => {
        if (event.pointerType === "mouse" && canOpen && !isEditingTitle && onPrefetch) {
          prefetchTimer.current = setTimeout(onPrefetch, 100);
        }
      }}
      onPointerLeave={() => clearTimeout(prefetchTimer.current)}
      className={cn(
        "group rounded-xl border bg-white p-3 transition-all sm:p-4",
        isSelected
          ? "border-primary-300 bg-primary-50/30 ring-2 ring-primary-200"
          : "border-slate-200 hover:border-slate-300 hover:shadow-sm",
        canOpen && !isEditingTitle ? "cursor-pointer" : isEditingTitle ? "" : "opacity-60"
      )}
    >
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1 sm:grid-cols-[auto_auto_minmax(0,1fr)_auto]">
        <button
          onClick={(e) => { e.stopPropagation(); onToggleSelect(); }}
          className="mt-1 shrink-0"
          aria-label={isSelected ? "Bỏ chọn" : "Chọn"}
        >
          <div className={cn(
            "w-4 h-4 rounded border-2 transition-colors flex items-center justify-center",
            isSelected
              ? "bg-primary-600 border-primary-600"
              : "bg-white border-slate-300 group-hover:border-primary-400"
          )}>
            {isSelected && (
              <svg className="w-3 h-3 text-white" fill="currentColor" viewBox="0 0 20 20">
                <path d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" />
              </svg>
            )}
          </div>
        </button>

        <div className="hidden sm:block"><Avatar name={meeting.title} size="md" colorScheme={colorMap[avatarKey]} /></div>

        <div className="flex-1 min-w-0">
          {isEditingTitle ? (
            <div className="flex items-center gap-1.5" onClick={stopCardEvents}>
              <input
                ref={titleInputRef}
                type="text"
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onKeyDown={handleTitleKeyDown}
                onBlur={commitRename}
                maxLength={200}
                className="flex-1 min-w-0 px-2 py-1 -mx-2 -my-1 text-base font-bold text-slate-800 bg-white border border-primary-300 rounded-lg outline-none focus:ring-2 focus:ring-primary-200 focus:border-primary-500 transition-all"
                placeholder="Nhập tên cuộc họp..."
                aria-label="Đổi tên cuộc họp"
              />
            </div>
          ) : (
            <div className="group flex items-start gap-1 min-w-0">
              <h3 className="min-w-0 break-words font-bold text-slate-800 sm:truncate" title={meeting.title}>
                {meeting.title}
              </h3>
              {onRename && !summaryRunning && (
                <Tooltip content="Đổi tên cuộc họp">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      startEditingTitle();
                    }}
                    aria-label="Đổi tên cuộc họp"
                    className="shrink-0 -mt-0.5 p-1 text-slate-300 hover:text-primary-600 hover:bg-primary-50 rounded-md transition-colors group-hover:text-slate-500"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                </Tooltip>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1 text-xs text-slate-500">
            <span className="flex items-center gap-1">
              <Calendar className="w-3 h-3" />
              {new Date(meeting.createdAt).toLocaleDateString("vi-VN")}
            </span>
            <span className="flex items-center gap-1 font-mono">
              <Clock className="w-3 h-3" />
              {formatDuration(meeting.duration)}
            </span>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Badge status={shown.status} />
            {onRemoveBackup && backups?.map(backup => (
              <DraftCountdown key={backup.draft.id} backup={backup} onRemove={onRemoveBackup} />
            ))}
          </div>
          {(shown.status === MEETING_STATUS.SUMMARIZING || shown.summaryProgress?.stage === "failed") && (
            <SummaryProgress meeting={shown}
              onCancel={summaryRunning ? () => cancelSummary(shown).catch(() => false)
                .finally(() => window.dispatchEvent(new Event("dashboard-refresh"))) : undefined} />
          )}
          {meeting.status === MEETING_STATUS.FAILED && meeting.errorMessage && (
            <p className="mt-1.5 text-xs text-red-600 truncate" title={meeting.errorMessage}>
              {meeting.errorMessage}
            </p>
          )}
        </div>

        <div className="col-start-2 flex items-center gap-1 justify-self-end sm:col-start-auto" onClick={(e) => e.stopPropagation()}>
          {currentTab === "all" && !summaryRunning && (REPROCESS_STATUS as readonly MeetingStatus[]).some(s => s === meeting.status) && (
            <Tooltip content="Xử lý lại">
              <button onClick={onReprocess} className="p-2 text-slate-400 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors">
                <RotateCcw className="w-4 h-4" />
              </button>
            </Tooltip>
          )}

          {meeting.status === MEETING_STATUS.DRAFT && (
            <Tooltip content="Lưu lên cloud">
              <button
                onClick={onFinalizeDraft}
                disabled={isFinalizing}
                className="p-2 text-primary-600 hover:bg-primary-50 rounded-lg transition-colors disabled:opacity-50"
              >
                {isFinalizing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
              </button>
            </Tooltip>
          )}

          {(meeting.status === MEETING_STATUS.COMPLETED || meeting.status === MEETING_STATUS.TRANSCRIBED) && (
            <Tooltip content="Xem / Sửa">
              <button onClick={onOpen} onFocus={onPrefetch} className="p-2 text-primary-600 hover:bg-primary-50 rounded-lg transition-colors">
                <Edit3 className="w-4 h-4" />
              </button>
            </Tooltip>
          )}

          {currentTab === "all" && (
            <Tooltip content="Xóa">
              <button onClick={onMoveToTrash} className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors">
                <Trash2 className="w-4 h-4" />
              </button>
            </Tooltip>
          )}

          {currentTab === "trash" && (
            <>
              <Tooltip content="Khôi phục">
                <button onClick={onRestore} className="p-2 text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors">
                  <FolderOpen className="w-4 h-4" />
                </button>
              </Tooltip>
              <Tooltip content="Xóa vĩnh viễn">
                <button onClick={onDeleteForever} className="p-2 text-red-600 hover:bg-red-50 rounded-lg transition-colors">
                  <Trash2 className="w-4 h-4" />
                </button>
              </Tooltip>
            </>
          )}
        </div>
      </div>
    </div>
  );
}


function DraftCountdown({ backup, onRemove }: { backup: DraftBackup; onRemove: (backup: DraftBackup) => Promise<void> }) {
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const expiresAt = backup.expiresAt;
  useEffect(() => {
    if (!expiresAt || expiresAt <= Date.now()) {
      setNow(Date.now());
      return;
    }
    const tick = () => {
      const time = Date.now();
      setNow(time);
      if (time >= expiresAt) clearInterval(timer);
    };
    const timer = setInterval(tick, 1000);
    tick();
    return () => clearInterval(timer);
  }, [expiresAt]);

  const remaining = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  const time = [Math.floor(remaining / 3600), Math.floor(remaining / 60) % 60, remaining % 60]
    .map(part => String(part).padStart(2, "0")).join(":");

  return (
    <button type="button" disabled={busy} title="Xóa ngay bản nháp trên thiết bị"
      aria-label={`Xóa ngay bản nháp ${backup.draft.title} trên thiết bị`}
      onClick={async event => {
        event.stopPropagation();
        setBusy(true);
        try { await onRemove(backup); }
        finally { setBusy(false); }
      }}
      className="inline-flex min-h-8 max-w-full flex-wrap items-center gap-x-1.5 rounded-md border border-slate-200 px-2 text-xs text-slate-600 hover:border-red-200 hover:text-red-700 disabled:opacity-50">
      <Clock className="size-3" aria-hidden="true" />
      {!expiresAt ? "Xóa bản nháp" : !remaining ? "Bản nháp đến hạn xóa" : (
        <>Xóa nháp sau <span className="font-mono tabular-nums">{time}</span></>
      )}
    </button>
  );
}
