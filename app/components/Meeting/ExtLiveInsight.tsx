"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Sparkles, Loader2 } from "lucide-react";
import { requestSegmentSummary } from "@/app/lib/api";
import { createAiSessionId } from "@/app/lib/ai-session";
import { LIVE_SUMMARY_INTERVAL_MS, liveSummaryIssue, type LiveSummaryIssue } from "@/app/lib/live-summary-status";
import type { ExtLiveSegment } from "@/app/lib/ext-sessions";
import LiveSummaryNotice from "../Live/LiveSummaryNotice";

export default function ExtLiveInsight({ segments, extensionSessionId, compact = false }: {
  segments: ExtLiveSegment[];
  extensionSessionId: string;
  compact?: boolean;
}) {
  return <Insights key={extensionSessionId} segments={segments} extensionSessionId={extensionSessionId} compact={compact} />;
}

function Insights({ segments, extensionSessionId, compact }: {
  segments: ExtLiveSegment[];
  extensionSessionId: string;
  compact: boolean;
}) {
  const [insights, setInsights] = useState<string[]>([]);
  const [issue, setIssue] = useState<LiveSummaryIssue | null>(null);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const processed = useRef(0);
  const queued = useRef<{ text: string; end: number } | null>(null);
  const session = useRef<string | null>(null);
  const failures = useRef(0);
  const nextAt = useRef(0);
  const mounted = useRef(false);
  const endRef = useRef<HTMLDivElement>(null);
  const pending = useMemo(() => segments.filter(segment => segment.text?.trim()), [segments]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (busy || (issue && !issue.automatic)) return;
    if (!queued.current) {
      const fresh = pending.slice(processed.current);
      if (fresh.map(segment => segment.text).join(" ").trim().split(/\s+/).length < 40) return;
      const lines: string[] = [];
      let length = 0;
      for (const segment of fresh) {
        const line = `${segment.speaker}: ${segment.text}`.slice(0, 5000);
        if (lines.length && length + line.length + 1 > 5000) break;
        lines.push(line);
        length += line.length + 1;
      }
      queued.current = { text: lines.join("\n"), end: processed.current + lines.length };
    }
    const wait = Math.max(nextAt.current, issue?.retryAt ?? 0) - Date.now();
    if (wait > 0) {
      const timer = setTimeout(() => setTick(value => value + 1), wait);
      return () => clearTimeout(timer);
    }
    const batch = queued.current;
    nextAt.current = Date.now() + LIVE_SUMMARY_INTERVAL_MS;
    setBusy(true);
    const sessionId = session.current ??= createAiSessionId("live");
    void requestSegmentSummary(batch.text, sessionId, insights.at(-1) ?? "", { kind: "extension", id: extensionSessionId })
      .then(summary => {
        if (!mounted.current) return;
        processed.current = batch.end;
        queued.current = null;
        failures.current = 0;
        setIssue(null);
        if (summary) setInsights(previous => [...previous, summary]);
      })
      .catch(error => { if (mounted.current) setIssue(liveSummaryIssue(error, ++failures.current)); })
      .finally(() => { if (mounted.current) setBusy(false); });
  }, [pending, tick, issue, busy, insights, extensionSessionId]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [insights]);

  return (
    <div className={`flex-1 bg-white ${compact ? "" : "rounded-2xl border"} flex flex-col min-h-0 overflow-hidden`}>
      <div className="p-3 border-b bg-indigo-50 flex items-center gap-2 shrink-0">
        <Sparkles className="w-4 h-4 text-indigo-600" />
        <span className="text-xs font-bold text-indigo-800 uppercase">Live Insights</span>
      </div>
      {issue && <LiveSummaryNotice issue={issue} onRetry={() => {
        if ((issue.retryAt ?? 0) > Date.now()) return;
        failures.current = 0;
        setIssue(null);
      }} />}
      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {!insights.length && !busy && !issue && (
          <p className="text-slate-400 italic text-center py-6 text-sm">
            AI tóm tắt sẽ hiện sau khi có đủ nội dung nói...
          </p>
        )}
        {insights.map((insight, index) => (
          <div key={index} className="flex gap-2">
            <span className="mt-1.5 w-2 h-2 rounded-full bg-green-500 shrink-0" />
            <p className="text-sm leading-relaxed text-slate-700">{insight}</p>
          </div>
        ))}
        {busy && <p className="flex gap-2 text-sm text-slate-500"><Loader2 className="w-4 h-4 animate-spin" />Đang tóm tắt…</p>}
        <div ref={endRef} className="h-2" />
      </div>
    </div>
  );
}
