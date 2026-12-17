"use client";
import { useState, useMemo, useCallback } from "react";
import type { DraftBackup } from "@/app/hooks/useDashboardMeetings";
import type { Meeting } from "@/app/lib/db";
import { Calendar, Search, Trash2 } from "lucide-react";
import MeetingCard from "./MeetingCard";
import MeetingListFilter, { type SortBy, type StatusFilter } from "./MeetingListFilter";
import EmptyState from "@/app/components/ui/EmptyState";
import Button from "@/app/components/ui/Button";

type DashboardTab = "all" | "trash";
const PAGE_SIZE = 20;

interface MeetingListViewProps {
  meetings: Meeting[];
  backups?: DraftBackup[];
  onRemoveBackup?: (backup: DraftBackup) => Promise<void>;
  currentTab: DashboardTab;
  selectedIds: string[];
  loading: boolean;
  isFinalizing: string | null;
  onToggleSelect: (id: string) => void;
  onToggleSelectAll: () => void;
  onOpenMeeting: (m: Meeting) => void;
  onPrefetchMeeting?: (m: Meeting) => void;
  onReprocess: (m: Meeting) => void;
  onFinalizeDraft: (m: Meeting) => void;
  onMoveToTrash: (id: string) => void;
  onRestore: (id: string) => void;
  onDeleteForever: (id: string) => void;
  onRename?: (m: Meeting, newTitle: string) => void;
  onMoveSelectedToTrash: () => void;
  onDeleteSelected: () => void;
  onEmptyTrash: () => void;
  onClearSelection: () => void;
  onNavigateToUpload?: () => void;
  onNavigateToLive?: () => void;
}

export default function MeetingListView({
  meetings, backups, onRemoveBackup, currentTab, selectedIds, loading, isFinalizing,
  onToggleSelect, onOpenMeeting, onPrefetchMeeting, onReprocess, onFinalizeDraft,
  onMoveToTrash, onRestore, onDeleteForever, onRename,
  onMoveSelectedToTrash, onDeleteSelected, onEmptyTrash, onClearSelection,
  onNavigateToUpload, onNavigateToLive
}: MeetingListViewProps) {
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<SortBy>("newest");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [prevTab, setPrevTab] = useState(currentTab);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  if (prevTab !== currentTab) {
    setPrevTab(currentTab);
    setSearch("");
    setStatusFilter("all");
    setSortBy("newest");
    setVisibleCount(PAGE_SIZE);
  }

  const filteredMeetings = useMemo(() => {
    let result = meetings;
    if (currentTab === "all") {
      if (search.trim()) {
        const q = search.toLowerCase();
        result = result.filter(m => m.title.toLowerCase().includes(q));
      }
      if (statusFilter !== "all") {
        result = result.filter(m => m.status === statusFilter);
      }
    }
    result = [...result].sort((a, b) => {
      let primary = 0;
      switch (sortBy) {
        case "newest": primary = b.createdAt - a.createdAt; break;
        case "oldest": primary = a.createdAt - b.createdAt; break;
        case "title": primary = a.title.localeCompare(b.title); break;
        case "duration": primary = (b.duration || 0) - (a.duration || 0); break;
        default: primary = 0;
      }
      return primary !== 0 ? primary : a.id.localeCompare(b.id);
    });
    return result;
  }, [meetings, currentTab, search, sortBy, statusFilter]);
  const visibleMeetings = filteredMeetings.slice(0, visibleCount);
  const hasMore = visibleMeetings.length < filteredMeetings.length;
  const allVisibleSelected = visibleMeetings.length > 0 && visibleMeetings.every(m => selectedIds.includes(m.id));

  const backupsByMeeting = useMemo(() => {
    const byMeeting = new Map<string, DraftBackup[]>();
    for (const backup of backups ?? []) {
      const group = byMeeting.get(backup.meetingId) ?? [];
      group.push(backup);
      byMeeting.set(backup.meetingId, group);
    }
    return byMeeting;
  }, [backups]);

  const resetFilters = useCallback(() => {
    setSearch("");
    setStatusFilter("all");
    setSortBy("newest");
    setVisibleCount(PAGE_SIZE);
  }, []);

  if (loading) {
    return (
      <div className="space-y-3">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="bg-white rounded-2xl border border-slate-200 p-4 animate-pulse">
            <div className="flex items-center gap-4">
              <div className="w-10 h-10 rounded-full bg-slate-200" />
              <div className="flex-1 space-y-2">
                <div className="h-4 bg-slate-200 rounded w-1/2" />
                <div className="h-3 bg-slate-100 rounded w-1/4" />
              </div>
              <div className="h-6 w-16 rounded-full bg-slate-200" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  const showFilter = currentTab === "all" && meetings.length > 0;

  return (
    <div>
      {showFilter && (
        <MeetingListFilter
          search={search}
          sortBy={sortBy}
          statusFilter={statusFilter}
          onSearchChange={value => { setSearch(value); setVisibleCount(PAGE_SIZE); onClearSelection(); }}
          onSortChange={value => { setSortBy(value); setVisibleCount(PAGE_SIZE); onClearSelection(); }}
          onStatusFilterChange={value => { setStatusFilter(value); setVisibleCount(PAGE_SIZE); onClearSelection(); }}
        />
      )}

      {(filteredMeetings.length > 0 || selectedIds.length > 0) && (
        <div className="flex flex-wrap items-center gap-3 mb-3 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" aria-label="Chọn tất cả cuộc họp đang hiển thị"
              checked={allVisibleSelected}
              disabled={!visibleMeetings.length}
              ref={el => { if (el) el.indeterminate = visibleMeetings.some(m => selectedIds.includes(m.id)) && !allVisibleSelected; }}
              onChange={e => {
                visibleMeetings.forEach(m => { if (selectedIds.includes(m.id) !== e.target.checked) onToggleSelect(m.id); });
              }} />
            Chọn tất cả đang hiển thị
          </label>
          {selectedIds.length > 0 && <span>Đã chọn {selectedIds.length}</span>}
          {selectedIds.length > 0 && <>
            <button onClick={onClearSelection} className="text-slate-600">Bỏ chọn</button>
            <button onClick={currentTab === "all" ? onMoveSelectedToTrash : onDeleteSelected} className="text-red-600 border border-red-200 rounded-lg px-3 py-2 ml-auto">
              {currentTab === "all" ? `Xóa ${selectedIds.length} cuộc họp đã chọn` : `Xóa vĩnh viễn ${selectedIds.length} cuộc họp`}
            </button>
          </>}
        </div>
      )}

      {filteredMeetings.length === 0 ? (
        currentTab === "trash" ? (
          <EmptyState
            icon={<Trash2 className="w-8 h-8" />}
            title="Thùng rác trống"
            description="Các cuộc họp đã xóa sẽ xuất hiện ở đây."
          />
        ) : meetings.length === 0 ? (
          <EmptyState
            icon={<Calendar className="w-8 h-8" />}
            title="Chưa có cuộc họp nào"
            description="Tải lên file audio hoặc ghi âm trực tiếp để bắt đầu."
            action={
              <div className="flex flex-wrap justify-center gap-2">
                {onNavigateToUpload && (
                  <Button variant="primary" onClick={onNavigateToUpload}>Tải file lên</Button>
                )}
                {onNavigateToLive && (
                  <Button variant="outline" onClick={onNavigateToLive}>Ghi âm trực tiếp</Button>
                )}
              </div>
            }
          />
        ) : (
          <EmptyState
            icon={<Search className="w-8 h-8" />}
            title="Không có kết quả phù hợp"
            description="Thử thay đổi bộ lọc hoặc từ khóa tìm kiếm."
            action={<Button variant="primary" onClick={resetFilters}>Xóa bộ lọc</Button>}
          />
        )
      ) : (
        <div id="tour-list" className="space-y-2 md:space-y-3">
          {currentTab === "trash" && (
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs text-slate-500">{meetings.length} mục trong thùng rác</p>
              <Button variant="danger" size="sm" onClick={onEmptyTrash}>Dọn sạch thùng rác</Button>
            </div>
          )}

          {visibleMeetings.map((m) => (
            <MeetingCard
              key={m.id}
              meeting={m}
              backups={backupsByMeeting.get(m.id)}
              onRemoveBackup={onRemoveBackup}
              currentTab={currentTab}
              isSelected={selectedIds.includes(m.id)}
              isFinalizing={isFinalizing === m.id}
              onToggleSelect={() => onToggleSelect(m.id)}
              onOpen={() => onOpenMeeting(m)}
              onPrefetch={() => onPrefetchMeeting?.(m)}
              onReprocess={() => onReprocess(m)}
              onFinalizeDraft={() => onFinalizeDraft(m)}
              onMoveToTrash={() => onMoveToTrash(m.id)}
              onRestore={() => onRestore(m.id)}
              onDeleteForever={() => onDeleteForever(m.id)}
              onRename={onRename ? (newTitle) => onRename(m, newTitle) : undefined}
            />
          ))}
        </div>
      )}

      {hasMore && (
        <div className="text-center py-4">
          <Button variant="outline" onClick={() => setVisibleCount(count => count + PAGE_SIZE)}>
            Tải thêm
          </Button>
        </div>
      )}
    </div>
  );
}
