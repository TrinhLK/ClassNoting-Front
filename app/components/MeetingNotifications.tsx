"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { createPortal } from "react-dom";
import { Bell } from "lucide-react";
import type { User } from "firebase/auth";
import Button from "./ui/Button";
import Modal from "./ui/Modal";
import { meetingActions, type IssuePage, type MeetingNotice } from "../lib/meeting-issues";
import { issueRequest, localMeetingNotices, noticesChanged } from "../lib/meeting-issues-client";

export default function MeetingNotifications({ user }: { user: User }) {
  const [open, setOpen] = useState(false);
  const [unseen, setUnseen] = useState(false);
  const [data, setData] = useState<IssuePage<MeetingNotice>>({ items: [], nextCursor: null });
  const [local, setLocal] = useState<MeetingNotice[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const version = useRef(0);

  const load = useCallback(async (cursor?: string) => {
    const attempt = ++version.current;
    setLoading(true);
    setError("");
    if (!cursor) setLocal(localMeetingNotices(user.uid));
    try {
      const page = await issueRequest<IssuePage<MeetingNotice>>(user, `/api/notifications${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`);
      if (attempt === version.current) setData(previous => cursor ? { ...page, items: [...previous.items, ...page.items] } : page);
    } catch (error) {
      if (attempt === version.current) setError(error instanceof Error ? error.message : "Không tải được thông báo.");
    } finally {
      if (attempt === version.current) setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    const refresh = () => open ? void load() : setUnseen(true);
    window.addEventListener(noticesChanged, refresh);
    return () => window.removeEventListener(noticesChanged, refresh);
  }, [open, load]);

  useEffect(() => () => { version.current++; }, []);

  const notices = [...new Map([...local, ...data.items].map(notice => [notice.id, notice])).values()]
    .sort((a, b) => b.createdAt - a.createdAt);
  return <>
    <button type="button" aria-label="Thông báo" aria-expanded={open} onClick={() => {
      setOpen(true);
      setUnseen(false);
      void load();
    }} className="relative rounded-lg p-2 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700">
      <Bell className="h-5 w-5" aria-hidden="true" />
      {unseen && <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-red-500" />}
    </button>
    {open && typeof document !== "undefined" && createPortal(<Modal isOpen={open} onClose={() => setOpen(false)} title="Thông báo cuộc họp">
      {error && <p role="alert" className="mb-3 text-sm text-red-700">{error} <Button size="sm" variant="outline" onClick={() => void load()}>Thử lại</Button></p>}
      {!notices.length && !error && <p role="status" className="text-sm text-slate-600">{loading ? "Đang tải thông báo…" : "Chưa có thông báo."}</p>}
      <ul className="divide-y divide-slate-200">
        {notices.map(notice => {
          const meeting = `/meeting/${encodeURIComponent(notice.meetingId)}`;
          const storedLocally = local.includes(notice);
          const report = storedLocally ? `${meeting}?report=1` : `${meeting}?reportError=${encodeURIComponent(notice.id)}`;
          return <li key={notice.id} className="space-y-1.5 py-3 text-sm">
            <p className="break-words font-semibold text-slate-900">{meetingActions[notice.action]} · {notice.meetingTitle}</p>
            <p className="break-words text-slate-700">{notice.message}</p>
            <p className="break-all text-xs text-slate-500">{new Date(notice.createdAt).toLocaleString("vi-VN")} · {notice.code}</p>
            <p className="break-all font-mono text-xs text-slate-500">{notice.id}{storedLocally && " · Lưu trên thiết bị này"}</p>
            <div className="flex flex-wrap gap-4">
              <Link className="font-medium text-indigo-700 underline" href={meeting} onClick={() => setOpen(false)}>Mở cuộc họp</Link>
              <Link className="font-medium text-indigo-700 underline" href={report} onClick={() => setOpen(false)}>Báo lỗi</Link>
            </div>
          </li>;
        })}
      </ul>
      {data.nextCursor && <Button size="sm" variant="outline" disabled={loading} onClick={() => void load(data.nextCursor!)}>{loading ? "Đang tải…" : "Xem thêm"}</Button>}
    </Modal>, document.body)}
  </>;
}
