"use client";

import React, { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { ClipboardList } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useTaskExtraction } from "../hooks/useTaskExtraction";
import type { Meeting } from "../lib/db";
import { readDashboardMeetings } from "../lib/db/dashboard-meetings";
import PageHeader from "../components/ui/PageHeader";
import AppShell from "../components/AppShell";
import Spinner from "../components/ui/Spinner";
import TaskList from "../components/Tasks/TaskList";
import Pagination from "../components/ui/Pagination";
import { usePagination } from "../hooks/usePagination";

export default function TaskManagerPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [loadingMeetings, setLoadingMeetings] = useState(false);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const { isProcessing, selectedMeeting, extractActionItems } = useTaskExtraction();
  const { visible, page, pageCount, setPage } = usePagination(meetings);
  const uid = user?.uid;

  useEffect(() => {
    setMeetings([]);
    setPage(0);
    setError(false);
    if (!uid) return;
    const controller = new AbortController();
    setLoadingMeetings(true);
    void readDashboardMeetings(uid, controller.signal, "tasks")
      .then(data => { if (!controller.signal.aborted) setMeetings(data.filter(meeting => !meeting.isDeleted)); })
      .catch(() => { if (!controller.signal.aborted) setError(true); })
      .finally(() => { if (!controller.signal.aborted) setLoadingMeetings(false); });
    return () => controller.abort();
  }, [uid, retry, setPage]);

  if (loading) {
    return <div className="h-screen flex items-center justify-center"><Spinner size="xl" /></div>;
  }

  return (
    <AppShell hideTopbar>
      <div className="flex flex-col h-full bg-slate-50 font-sans overflow-hidden">
        <PageHeader variant="default" sticky title="Danh sách cuộc họp cần xử lý" subtitle="Trích xuất công việc từ biên bản bằng AI" icon={<ClipboardList className="w-5 h-5" />} />
      <div className="flex-1 overflow-y-auto p-4 md:p-8">
        <div className="max-w-5xl mx-auto">
          {error ? <p role="alert" className="text-sm text-red-600">
            Không thể tải cuộc họp. <button className="underline" onClick={() => setRetry(n => n + 1)}>Thử lại</button>
          </p> : <TaskList
            meetings={visible}
            loading={loadingMeetings}
            isProcessing={isProcessing}
            selectedMeetingId={selectedMeeting?.id || null}
            onOpenMeeting={(m) => router.push(`/meeting/${m.id}`)}
            onViewDetails={(m) => router.push(`/tasks/${m.id}`)}
            onExtract={extractActionItems}
          />}
          <Pagination label="cuộc họp cần xử lý" page={page} pageCount={pageCount} onChange={setPage} />
          </div>
        </div>
      </div>
    </AppShell>
  );
}
