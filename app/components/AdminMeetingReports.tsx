"use client";

import { useState } from "react";
import Card from "./ui/Card";
import Button from "./ui/Button";
import { meetingActions, type IssuePage, type MeetingIssue } from "../lib/meeting-issues";

export default function AdminMeetingReports({ request }: { request: (path: string, init?: RequestInit) => Promise<unknown> }) {
  const [data, setData] = useState<IssuePage<MeetingIssue>>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function load(cursor?: string) {
    setBusy(true);
    setError("");
    try {
      const page = await request(`/api/admin/meeting-reports${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`) as IssuePage<MeetingIssue>;
      setData(previous => cursor && previous ? { ...page, items: [...previous.items, ...page.items] } : page);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Không tải được báo lỗi.");
    } finally { setBusy(false); }
  }

  async function review(id: string) {
    setBusy(true);
    setError("");
    try {
      const { reviewedAt } = await request("/api/admin/meeting-reports", { method: "PATCH", body: JSON.stringify({ id }) }) as { reviewedAt: number };
      setData(previous => previous && { ...previous, items: previous.items.map(item => item.id === id ? { ...item, reviewedAt } : item) });
    } catch (error) {
      setError(error instanceof Error ? error.message : "Không cập nhật được báo cáo.");
    } finally { setBusy(false); }
  }

  return <Card className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold text-slate-900">Báo lỗi cuộc họp</h2>
      <div className="flex gap-2">
        {open && <Button variant="outline" size="sm" disabled={busy} onClick={() => void load()}>Làm mới</Button>}
        <Button variant="secondary" size="sm" aria-expanded={open} onClick={() => {
          setOpen(!open);
          if (!open && !data && !busy) void load();
        }}>{open ? "Thu gọn" : "Xem báo cáo"}</Button>
      </div>
    </div>
    {open && <>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {busy && !data && <p role="status" className="text-sm text-slate-500">Đang tải báo cáo…</p>}
      {data?.items.length === 0 && <p className="text-sm text-slate-500">Chưa có báo cáo.</p>}
      <ul className="divide-y divide-slate-200">
        {data?.items.map(report => <li key={report.id} className="space-y-2 py-3 text-sm">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="break-words font-semibold text-slate-900">{report.meetingTitle}{report.localDraft && " · Bản nháp trên thiết bị"}</p>
              <p className="break-all text-xs text-slate-500">{report.reporterEmail || report.reporterUid} · {new Date(report.createdAt).toLocaleString("vi-VN")}</p>
            </div>
            {report.reviewedAt ? <span className="text-xs font-medium text-emerald-700">Đã xem</span>
              : <Button variant="outline" size="sm" disabled={busy} onClick={() => void review(report.id)}>Đánh dấu đã xem</Button>}
          </div>
          <p className="whitespace-pre-wrap break-words text-slate-700">{report.description}</p>
          {report.relatedError && <div className="space-y-1 rounded-lg bg-slate-50 p-2 text-xs text-slate-700">
            <p>{meetingActions[report.relatedError.action]} · {report.relatedError.message}</p>
            <p className="break-all font-mono">{report.relatedError.code} · {report.relatedError.id}</p>
          </div>}
          <p className="break-all text-xs text-slate-500">Cuộc họp {report.meetingId} · Báo cáo {report.id}</p>
        </li>)}
      </ul>
      {data?.nextCursor && <Button variant="outline" size="sm" disabled={busy} onClick={() => void load(data.nextCursor!)}>Xem thêm</Button>}
    </>}
  </Card>;
}
