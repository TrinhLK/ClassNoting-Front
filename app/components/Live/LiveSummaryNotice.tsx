import type { LiveSummaryIssue } from "@/app/lib/live-summary-status";
import Link from "next/link";
import { useEffect, useState } from "react";

export default function LiveSummaryNotice({ issue, onRetry, isRecording }: {
  issue: LiveSummaryIssue;
  onRetry: () => void;
  isRecording?: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!issue.retryAt || issue.automatic) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, issue.retryAt - Date.now()));
    return () => clearTimeout(timer);
  }, [issue.retryAt, issue.automatic]);
  const retryTime = issue.retryAt && new Date(issue.retryAt).toLocaleString("vi-VN", {
    hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit",
  });
  return (
    <div role="status" className="shrink-0 bg-amber-50 px-4 py-2 text-sm text-amber-900">
      <p className="font-semibold">{issue.message}</p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {isRecording !== undefined && <span>{isRecording ? "Ghi âm và lưu transcript vẫn tiếp tục." : "Transcript đã nhận vẫn có thể lưu."}</span>}
        {retryTime && <span>{issue.automatic ? "Tự thử lại sau" : "Có thể thử lại sau"} {retryTime}.</span>}
        {issue.settings && <Link className="underline" href={`/settings#${issue.settings}`} target="_blank" rel="noopener noreferrer">
          {issue.settings === "minutes" ? "Xem số phút" : "Thiết lập Gemini"}
        </Link>}
        {!issue.automatic && <button type="button" disabled={!!issue.retryAt && issue.retryAt > now}
          className="font-semibold underline disabled:opacity-50" onClick={onRetry}>Thử lại tóm tắt</button>}
        {issue.requestId && <span className="text-xs">Mã hỗ trợ {issue.requestId}</span>}
      </div>
    </div>
  );
}
