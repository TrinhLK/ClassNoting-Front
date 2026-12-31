"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { createPortal } from "react-dom";
import { ArrowLeft, Bell, Check, X } from "lucide-react";
import type { User } from "firebase/auth";
import Button from "./ui/Button";
import { maxNoticeReadBatch, meetingActions, meetingNoticeGuidance, SUMMARY_DONE, type MeetingNotice, type MeetingNoticePage } from "../lib/meeting-issues";
import { issueRequest, localMeetingNotices, noticesChanged, readLocalMeetingNotices } from "../lib/meeting-issues-client";

const emptyPage: MeetingNoticePage = { items: [], nextCursor: null, readThrough: 0 };

export default function MeetingNotifications({ user }: { user: User }) {
  const [open, setOpen] = useState(false);
  const [unseen, setUnseen] = useState(false);
  const [data, setData] = useState(emptyPage);
  const [local, setLocal] = useState<MeetingNotice[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [detailId, setDetailId] = useState<string>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [position, setPosition] = useState({ top: 0, left: 12, width: 320 });
  const version = useRef(0);
  const applied = useRef(0);
  const pending = useRef<Promise<void> | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const panelId = useId();
  const headingId = useId();

  const load = useCallback(async (cursor?: string) => {
    const attempt = ++version.current;
    setLoading(true);
    setError("");
    if (!cursor) setLocal(localMeetingNotices(user.uid));
    try {
      const page = await issueRequest<MeetingNoticePage>(user, `/api/notifications${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`);
      // Reopening the bell starts another load: still show this one unless a newer one already arrived.
      if (attempt < applied.current) return;
      applied.current = attempt;
      setData(previous => {
        const previousById = new Map(previous.items.map(notice => [notice.id, notice]));
        const current = page.items.map(notice => {
          const knownRead = previousById.get(notice.id)?.readAt;
          return !notice.readAt && knownRead ? { ...notice, readAt: knownRead } : notice;
        });
        const items = cursor ? [...new Map([...previous.items, ...current].map(notice => [notice.id, notice])).values()] : current;
        // Keep a notice open even when new arrivals shift it off the first page.
        const active = detailId ? previousById.get(detailId) : undefined;
        if (!cursor && active && !items.some(notice => notice.id === active.id)) items.push(active);
        return { ...page, items, readThrough: Math.max(previous.readThrough, page.readThrough || 0) };
      });
      setUnseen(false);
    } catch (error) {
      if (attempt === version.current) setError(error instanceof Error ? error.message : "Không tải được thông báo.");
    } finally {
      if (attempt === version.current) setLoading(false);
    }
  }, [user, detailId]);

  const close = useCallback((restoreFocus = false) => {
    setOpen(false);
    setDetailId(undefined);
    setSelected([]);
    if (restoreFocus) trigger.current?.focus();
  }, []);

  const placePanel = useCallback(() => {
    const anchor = trigger.current?.getBoundingClientRect();
    if (!anchor) return;
    const width = Math.min(440, window.innerWidth - 24);
    const left = Math.max(12, Math.min(anchor.right - width, window.innerWidth - width - 12));
    setPosition({ top: Math.round(anchor.bottom) + 8, left, width });
  }, []);

  useEffect(() => {
    // Load right away, open or not, so the new notice is already listed when the bell is clicked.
    const refresh = (event: Event) => {
      const notice = (event as CustomEvent<MeetingNotice | null>).detail;
      if (notice) setData(previous => ({ ...previous, items: [notice, ...previous.items.filter(item => item.id !== notice.id)] }));
      else setUnseen(true);
      void load();
    };
    // A report may have finished in another tab or on another device.
    const refreshVisible = () => { if (!document.hidden) void load(); };
    window.addEventListener(noticesChanged, refresh);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      window.removeEventListener(noticesChanged, refresh);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !trigger.current?.contains(event.target) && !panel.current?.contains(event.target)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (detailId) setDetailId(undefined);
      else close(true);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    window.addEventListener("resize", placePanel);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("resize", placePanel);
    };
  }, [open, close, detailId, placePanel]);

  // A report may have finished while the app was closed, so check once instead of waiting for a click.
  const initial = useRef(load);
  useEffect(() => { void initial.current(); }, []);
  useEffect(() => { if (open) heading.current?.focus(); }, [open, detailId]);
  useEffect(() => {
    applied.current = 0;
    return () => { version.current++; applied.current = Infinity; };
  }, []);

  const { notices, serverIds, unreadIds } = useMemo(() => {
    const serverIds = new Set(data.items.map(notice => notice.id));
    const localById = new Map(local.map(notice => [notice.id, notice]));
    const combined = new Map(localById);
    for (const notice of data.items) {
      const readAt = notice.readAt || localById.get(notice.id)?.readAt;
      combined.set(notice.id, { ...notice, readAt: readAt || (notice.createdAt <= data.readThrough ? data.readThrough : undefined) });
    }
    const notices = [...combined.values()].sort((a, b) => b.createdAt - a.createdAt);
    return { notices, serverIds, unreadIds: notices.filter(notice => !notice.readAt).map(notice => notice.id) };
  }, [data.items, data.readThrough, local]);

  const detail = notices.find(notice => notice.id === detailId);
  const selectedUnread = selected.filter(id => unreadIds.includes(id));
  const allVisibleSelected = unreadIds.length > 0 && selectedUnread.length === unreadIds.length;

  function markRead(ids: string[] | "all") {
    setSaving(true);
    const write = () => writeReadStatus(ids);
    const job = pending.current ? pending.current.then(write) : write();
    pending.current = job;
    void job.finally(() => {
      if (pending.current !== job) return;
      pending.current = null;
      setSaving(false);
    });
  }

  async function writeReadStatus(ids: string[] | "all") {
    setError("");
    const applyLocal = (ids: string[], readAt: number) => {
      const set = new Set(ids);
      setLocal(readLocalMeetingNotices(user.uid, set, readAt));
      setSelected(previous => previous.filter(id => !set.has(id)));
    };
    const update = <T,>(body: { ids: string[] } | { all: true }) =>
      issueRequest<T>(user, "/api/notifications", { method: "PATCH", body: JSON.stringify(body) });
    try {
      const now = Date.now();
      if (ids === "all") {
        applyLocal(local.filter(notice => notice.createdAt <= now).map(notice => notice.id), now);
        const result = await update<{ readThrough: number }>({ all: true });
        setData(previous => ({ ...previous, readThrough: Math.max(previous.readThrough, result.readThrough) }));
        setSelected([]);
      } else {
        applyLocal(ids.filter(id => !serverIds.has(id)), now);
        const remote = ids.filter(id => serverIds.has(id));
        for (let offset = 0; offset < remote.length; offset += maxNoticeReadBatch) {
          const batch = remote.slice(offset, offset + maxNoticeReadBatch);
          const { readAt } = await update<{ readAt: number }>({ ids: batch });
          const group = new Set(batch);
          setData(previous => ({ ...previous, items: previous.items.map(notice =>
            group.has(notice.id) ? { ...notice, readAt: notice.readAt || readAt } : notice) }));
          applyLocal(batch, readAt);
        }
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : "Chưa đánh dấu được thông báo. Hãy thử lại.");
    }
  }

  return <>
    <button ref={trigger} type="button" aria-label="Thông báo" aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => {
      if (open) { close(true); return; }
      placePanel();
      setOpen(true);
      void load();
    }} className="relative rounded-lg p-2 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700">
      <Bell className="h-5 w-5" aria-hidden="true" />
      {(unseen || unreadIds.length > 0) && <span aria-label="Có thông báo chưa đọc" className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-indigo-600" />}
    </button>
    {open && createPortal(
      <section ref={panel} id={panelId} aria-labelledby={headingId}
        style={{ ...position, maxHeight: `min(34rem, calc(100dvh - ${position.top + 12}px))` }}
        className="fixed z-[var(--z-modal)] flex min-h-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
        <header className="flex shrink-0 items-center gap-2 border-b border-slate-100 px-3 py-2.5">
          {detail && <button type="button" aria-label="Quay lại danh sách thông báo" onClick={() => setDetailId(undefined)}
            className="rounded-md p-1.5 text-slate-600 hover:bg-slate-100"><ArrowLeft className="h-4 w-4" aria-hidden="true" /></button>}
          <h2 id={headingId} ref={heading} tabIndex={-1} className="flex-1 font-semibold text-slate-900">{detail ? "Chi tiết thông báo" : "Thông báo"}</h2>
          <button type="button" aria-label="Đóng thông báo" onClick={() => close(true)} className="rounded-md p-1.5 text-slate-600 hover:bg-slate-100"><X className="h-4 w-4" aria-hidden="true" /></button>
        </header>
        {error && <p role="alert" className="shrink-0 px-3 py-2 text-sm text-red-700">{error}</p>}
        {detail ? <NoticeDetail notice={detail} storedLocally={!serverIds.has(detail.id)} close={() => close()} /> : <>
          {!!notices.length && <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-100 px-3 py-2 text-xs">
            <label className="flex items-center gap-1.5 text-slate-700">
              <input type="checkbox" checked={allVisibleSelected} disabled={saving || !unreadIds.length}
                onChange={() => setSelected(allVisibleSelected ? [] : unreadIds)} />
              Chọn các mục chưa đọc trên danh sách
            </label>
            {selectedUnread.length > 0 && <button type="button" disabled={saving} onClick={() => void markRead(selectedUnread)}
              className="font-medium text-indigo-700 hover:underline disabled:opacity-50">Đánh dấu đã đọc ({selectedUnread.length})</button>}
            <button type="button" disabled={saving || (!unreadIds.length && !data.nextCursor)} onClick={() => void markRead("all")}
              className="ml-auto font-medium text-indigo-700 hover:underline disabled:opacity-50">Đánh dấu tất cả đã đọc</button>
          </div>}
          <div className="min-h-0 overflow-y-auto">
            {!notices.length && <div className="p-4 text-sm text-slate-600">
              {error ? <Button size="sm" variant="outline" onClick={() => void load()}>Tải lại</Button>
                : <p role="status">{loading ? "Đang tải thông báo…" : "Chưa có thông báo."}</p>}
            </div>}
            <ul className="divide-y divide-slate-100">
              {notices.map(notice => <li key={notice.id} className={`flex min-w-0 items-center gap-2 px-3 ${notice.readAt ? "" : "bg-indigo-50/70"}`}>
                <input type="checkbox" aria-label={`Chọn thông báo ${meetingActions[notice.action]} · ${notice.meetingTitle}`}
                  checked={selectedUnread.includes(notice.id)} disabled={saving || !!notice.readAt}
                  onChange={() => setSelected(previous => previous.includes(notice.id) ? previous.filter(id => id !== notice.id) : [...previous, notice.id])} />
                {notice.code === SUMMARY_DONE
                  ? <Link href={`/meeting/${encodeURIComponent(notice.meetingId)}`} className="min-w-0 flex-1 py-3 text-left hover:underline" onClick={() => {
                    if (!notice.readAt) markRead([notice.id]);
                    close();
                  }}><NoticeSummary notice={notice} /></Link>
                  : <button type="button" className="min-w-0 flex-1 py-3 text-left hover:underline" onClick={() => {
                    setDetailId(notice.id);
                    if (!notice.readAt) markRead([notice.id]);
                  }}><NoticeSummary notice={notice} /></button>}
                {!notice.readAt && <button type="button" disabled={saving} title="Đánh dấu đã đọc"
                  aria-label={`Đánh dấu đã đọc ${meetingActions[notice.action]} · ${notice.meetingTitle}`} onClick={() => void markRead([notice.id])}
                  className="shrink-0 rounded-md p-2 text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"><Check className="h-4 w-4" aria-hidden="true" /></button>}
              </li>)}
            </ul>
            {data.nextCursor && <div className="border-t border-slate-100 p-2 text-center">
              <Button size="sm" variant="ghost" disabled={loading} onClick={() => void load(data.nextCursor!)}>{loading ? "Đang tải…" : "Xem thêm"}</Button>
            </div>}
          </div>
        </>}
      </section>, document.body)}
  </>;
}

const formatNoticeTime = (timestamp: number) => new Date(timestamp).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" });

function NoticeSummary({ notice }: { notice: MeetingNotice }) {
  const label = notice.code === SUMMARY_DONE ? "Đã tóm tắt xong" : meetingActions[notice.action];
  return <>
    <span className={`block truncate text-sm text-slate-900 ${notice.readAt ? "" : "font-semibold"}`}>{label} · {notice.meetingTitle}</span>
    <span className="mt-0.5 block text-xs text-slate-500">{formatNoticeTime(notice.createdAt)} · {notice.readAt ? "Đã đọc" : "Chưa đọc"}</span>
  </>;
}

function NoticeDetail({ notice, storedLocally, close }: { notice: MeetingNotice; storedLocally: boolean; close: () => void }) {
  const meeting = `/meeting/${encodeURIComponent(notice.meetingId)}`;
  const report = storedLocally ? `${meeting}?report=1` : `${meeting}?reportError=${encodeURIComponent(notice.id)}`;
  const suggestion = meetingNoticeGuidance(notice);
  return <div className="min-h-0 space-y-3 overflow-y-auto p-4 text-sm">
    <div>
      <h3 className="break-words font-semibold text-slate-900">{meetingActions[notice.action]} · {notice.meetingTitle}</h3>
      <p className="text-xs text-slate-500">{formatNoticeTime(notice.createdAt)} · {notice.readAt ? "Đã đọc" : "Chưa đọc"}</p>
    </div>
    <p className="break-words text-slate-700">{notice.message}</p>
    <div className="space-y-1 rounded-lg bg-slate-50 p-3 text-slate-700">
      <h4 className="font-semibold">Gợi ý xử lý</h4>
      <p>{suggestion.text}</p>
      {suggestion.link && <Link className="inline-block font-medium text-indigo-700 underline" href={suggestion.link.href} onClick={close}>{suggestion.link.label}</Link>}
    </div>
    <p className="break-all text-xs text-slate-600">Mã lỗi <code>{notice.code}</code><br />Mã tham chiếu <code>{notice.id}</code>
      {storedLocally && <><br />Lưu trên thiết bị này</>}</p>
    <div className="flex flex-wrap gap-4">
      <Link className="font-medium text-indigo-700 underline" href={meeting} onClick={close}>Mở cuộc họp</Link>
      <Link className="font-medium text-indigo-700 underline" href={report} onClick={close}>Báo lỗi</Link>
    </div>
  </div>;
}
