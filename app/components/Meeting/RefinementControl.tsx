"use client";
import { useEffect, useState } from "react";
import { postGemini } from "@/app/lib/api";
import { auth } from "@/app/lib/firebase";
import { getMeetingById, type Meeting } from "@/app/lib/db";
import { explainRefinementError } from "@/app/lib/refinementError";

export default function RefinementControl({ meeting, onUpdate, disabled = false }: { meeting: Meeting; onUpdate: (m: Meeting) => void; disabled?: boolean }) {
  const [status, setStatus] = useState(meeting.refinement?.status || "");
  const [error, setError] = useState(meeting.refinement?.error || "");
  async function request(method: "POST" | "GET") {
    const token = await auth.currentUser?.getIdToken();
    const res = await fetch(`/api/meetings/${encodeURIComponent(meeting.id)}/refine`, { method, headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json().catch(() => ({error:`Máy chủ tạm thời không phản hồi (HTTP ${res.status}). Vui lòng thử lại sau.`}));
    if (!res.ok) throw new Error(explainRefinementError(data.error || "Hậu xử lý thất bại"));
    setStatus(data.refinement?.status || ""); setError(data.refinement?.error || "");
    if (data.refinement?.status === "completed") {
      try {
        await postGemini({ mode: "speaker_names", text: "Đối chiếu tên sau phân tích audio", sessionId: `speakers-${meeting.id}`, aiMeeting: { kind: "meeting", id: meeting.id } });
      } catch (error) {
        setError(error instanceof Error ? error.message : "Chưa đối chiếu được tên người nói");
      }
      const updated = await getMeetingById(meeting.id); if (updated) onUpdate(updated);
    }
  }
  useEffect(() => {
    if (!["queued", "running"].includes(status)) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    const poll = async () => {
      try { await request("GET"); failures = 0; }
      catch (e) {
        failures++;
        if (!cancelled) {
          setError(String(e instanceof Error ? e.message : e));
          if (failures >= 3) { setStatus("failed"); return; }
        }
      }
      if (!cancelled) timer = setTimeout(poll, failures ? 5000 * 2 ** failures : 5000);
    };
    timer = setTimeout(poll, 1000);
    return () => { cancelled = true; clearTimeout(timer); };
    // request reads the current meeting; restart polling when it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, meeting.id]);
  if (!meeting.audioUrl && !meeting.extensionSessionId) return null;
  const busy = ["starting", "queued", "running"].includes(status);
  return <div className="px-4 py-2 text-sm border-b flex flex-wrap items-center gap-3">
    <button type="button" disabled={busy || disabled} className="text-indigo-700 disabled:opacity-50" onClick={async () => {
      setError(""); setStatus("starting");
      try { await request("POST"); } catch (e) { setStatus("failed"); setError(e instanceof Error ? e.message : String(e)); }
    }}>{busy ? "Đang phân tích lại người nói…" : "Phân tích lại người nói từ audio"}</button>
    <span className="text-slate-500">{status === "completed" ? "Đã cập nhật transcript. Có thể tạo lại tóm tắt." : "Giữ các đoạn đã chỉnh sửa thủ công."}</span>
    {error && <span role="alert" className="text-amber-700">{explainRefinementError(error)}</span>}
  </div>;
}
