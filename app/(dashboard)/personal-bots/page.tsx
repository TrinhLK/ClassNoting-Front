"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useState } from "react";
import { useAuth } from "@/app/context/AuthContext";
import Button from "@/app/components/ui/Button";
import Input from "@/app/components/ui/Input";

const labels: Record<string, string> = {
  scheduled: "Đã hẹn", joining: "Đang mở Meet", waiting: "Đang chờ vào phòng",
  recording: "Đang ghi", saving: "Đang lưu", complete: "Đã lưu audio",
  cancelled: "Đã hủy", failed: "Gặp lỗi",
};
type Job = { id: string; title: string; joinAt: number; stopAt: number; state: string; detail?: string; cancelRequested?: boolean; meetingId?: string };
type Overview = { enabled: boolean; profileId?: string; linkedEmail?: string | null; jobs?: Job[] };

export default function PersonalBotsPage() {
  const { user } = useAuth();
  const [overview, setOverview] = useState<Overview>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState("");
  const [meetingUrl, setMeetingUrl] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");

  const call = useCallback(async (body?: Record<string, unknown>) => {
    if (!user) throw new Error("Vui lòng đăng nhập.");
    const res = await fetch("/api/personal-bots", {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${await user.getIdToken()}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
    const result = await res.json();
    if (!res.ok) throw new Error(result.error || "Không thể truy cập lịch ghi.");
    return result;
  }, [user]);

  useEffect(() => {
    setOverview(undefined);
    setError("");
    if (!user) return;
    let done = false;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const result = await call();
        if (!done) setOverview(result);
      } catch {
        if (!done) setError("Chưa tải được lịch ghi. Hệ thống đang thử lại.");
      } finally {
        if (!done) timer = setTimeout(read, 8000);
      }
    };
    void read();
    return () => { done = true; clearTimeout(timer); };
  }, [call, user]);

  async function change(body: Record<string, unknown>) {
    setBusy(true);
    setError("");
    try {
      await call(body);
      setOverview(await call());
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không thể cập nhật lịch.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function schedule(event: FormEvent) {
    event.preventDefault();
    if (await change({ action: "schedule", title, meetingUrl, joinAt: new Date(start).getTime(), stopAt: new Date(end).getTime() })) {
      setTitle("");
      setMeetingUrl("");
    }
  }

  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return <main className="mx-auto max-w-3xl space-y-5 px-4 py-6 sm:px-6">
    <div>
      <Link href="/" className="text-sm text-indigo-700 hover:underline">Cuộc họp của tôi</Link>
      <h1 className="mt-2 text-2xl font-bold text-slate-900">Bot cá nhân</h1>
    </div>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {!user && <p className="text-sm text-slate-600">Đăng nhập để xem lịch ghi của anh.</p>}
    {user && !overview && <p role="status" className="text-sm text-slate-600">Đang tải lịch ghi…</p>}
    {overview?.enabled === false && <p className="text-sm text-slate-600">Bot cá nhân chưa được bật cho tài khoản này.</p>}
    {overview?.enabled && <>
      {overview.linkedEmail ? <form onSubmit={schedule} className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
        <p className="break-words text-sm text-slate-700">Tài khoản Google của bot <strong>{overview.linkedEmail}</strong>. Nếu phòng cần lời mời, hãy nhờ chủ trì mời địa chỉ này.</p>
        <Input label="Tên cuộc họp" required maxLength={150} value={title} onChange={e => setTitle(e.target.value)} />
        <Input label="Link Google Meet" required type="url" value={meetingUrl} onChange={e => setMeetingUrl(e.target.value)} />
        <p className="text-sm text-slate-600">Múi giờ thiết bị {timezone}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Input label="Giờ vào phòng" type="datetime-local" required value={start} onChange={e => setStart(e.target.value)} />
          <Input label="Giờ dừng" type="datetime-local" required value={end} onChange={e => setEnd(e.target.value)} />
        </div>
        <Button type="submit" loading={busy}>Đặt lịch ghi</Button>
      </form> : <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="font-semibold text-slate-800">Liên kết Google</h2>
        <p className="text-sm text-slate-600">Bản thử dùng phiên đăng nhập Chromium riêng trên VPS. Quản trị viên VPS cần mở màn hình đăng nhập cho hồ sơ này trước khi anh có thể đặt lịch.</p>
        <p className="break-all font-mono text-xs text-slate-700">{overview.profileId}</p>
      </div>}
      <section aria-label="Lịch ghi cá nhân" className="space-y-2">
        {!(overview.jobs?.length) && <p className="text-sm text-slate-600">Chưa có lịch ghi.</p>}
        {overview.jobs?.map(job => <article key={job.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
          <div className="min-w-0">
            <h2 className="break-words font-semibold">{job.title}</h2>
            <p className="text-sm text-slate-600">{new Date(job.joinAt).toLocaleString("vi-VN")} · {job.cancelRequested && !["complete", "failed", "cancelled"].includes(job.state) ? "Đã gửi lệnh dừng" : labels[job.state] || job.state}</p>
            {job.detail && <p className="text-sm text-slate-600">{job.detail}</p>}
          </div>
          {job.meetingId && <Link className="text-sm text-indigo-700 hover:underline" href={`/meeting/${job.meetingId}`}>Mở bản ghi</Link>}
          {!job.cancelRequested && ["scheduled", "joining", "waiting", "recording"].includes(job.state) && (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void change({ action: "cancel", id: job.id })}>
              {job.state === "scheduled" ? "Hủy lịch" : "Dừng"}
            </Button>
          )}
        </article>)}
      </section>
    </>}
  </main>;
}
