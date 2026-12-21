"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Flag } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { MEETING_STATUS } from "../../lib/constants";
import { issueRequest } from "../../lib/meeting-issues-client";
import { issueIdPattern, reportDescriptionLimit } from "../../lib/meeting-issues";
import Button from "../ui/Button";
import Modal from "../ui/Modal";

export default function ReportIssue({ meeting }: { meeting: { id: string; title: string; userId: string; status: string } }) {
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const id = params?.get("reportError") ?? "";
  const errorId = issueIdPattern.test(id) ? id : undefined;
  const fromNotice = errorId || (params?.get("report") === "1" ? "local" : "");
  const [requested, setRequested] = useState(false);
  const [dismissed, setDismissed] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState("");
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const attempt = useRef<{ description: string; id: string } | null>(null);
  const descriptionId = useId();
  const { user } = useAuth();
  useEffect(() => { if (!fromNotice) setDismissed(""); }, [fromNotice]);
  if (!user || user.uid !== meeting.userId) return null;
  const owner = user;

  const close = () => {
    if (pending.current) return;
    setRequested(false);
    setDismissed(fromNotice);
    setError("");
    setReceipt("");
    if (fromNotice) {
      const next = new URLSearchParams(params?.toString());
      next.delete("reportError");
      next.delete("report");
      router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
    }
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || !description.trim()) return;
    pending.current = true;
    setSaving(true);
    setError("");
    try {
      if (attempt.current?.description !== description) attempt.current = { description, id: crypto.randomUUID() };
      const data = await issueRequest<{ id: string }>(owner, `/api/meetings/${encodeURIComponent(meeting.id)}/report`, {
        method: "POST", body: JSON.stringify({ description, reportId: attempt.current.id,
          ...(meeting.status === MEETING_STATUS.DRAFT ? { draftTitle: meeting.title.slice(0, 250) || "Bản nháp" } : {}),
          ...(errorId && dismissed !== fromNotice ? { errorId } : {}) }),
      });
      attempt.current = null;
      setReceipt(data.id);
      setDescription("");
    } catch (error) {
      setError(error instanceof Error ? error.message : "Chưa gửi được báo lỗi.");
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  const open = requested || (!!fromNotice && dismissed !== fromNotice);
  return <>
    <Button variant="outline" size="sm" aria-label="Báo lỗi cuộc họp" title="Báo lỗi cuộc họp"
      className="min-h-9 px-2.5 md:px-3" leftIcon={<Flag className="h-4 w-4" />} onClick={() => setRequested(true)}>
      <span className="hidden md:inline">Báo lỗi</span>
    </Button>
    {open && typeof document !== "undefined" && createPortal(<Modal isOpen={open} onClose={close} title="Báo lỗi cuộc họp"
      closeOnBackdrop={!saving} closeOnEsc={!saving} showCloseButton={!saving}>
      <p className="mb-3 break-words font-medium text-slate-900">{meeting.title}</p>
      {receipt ? <div role="status" className="space-y-3">
        <p className="text-sm text-emerald-800">Đã gửi báo cáo cho quản trị viên.</p>
        <p className="break-all text-xs text-slate-500">Mã báo cáo {receipt}</p>
        <Button variant="outline" onClick={close}>Đóng</Button>
      </div> : (
        <form onSubmit={submit} className="space-y-3">
          {errorId && dismissed !== fromNotice && <p className="break-all text-xs text-slate-500">Kèm thông báo lỗi {errorId}</p>}
          <label htmlFor={descriptionId} className="block text-sm font-medium text-slate-700">Mô tả lỗi</label>
          <textarea id={descriptionId} required rows={5} maxLength={reportDescriptionLimit} value={description} disabled={saving}
            onChange={event => setDescription(event.target.value)} placeholder="Bạn đã thao tác gì và gặp lỗi ở bước nào?"
            className="w-full rounded-lg border border-slate-300 p-3 text-sm" />
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          <Button type="submit" disabled={saving || !description.trim()}>{saving ? "Đang gửi…" : "Gửi báo lỗi"}</Button>
        </form>
      )}
    </Modal>, document.body)}
  </>;
}
