"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Sparkles, Loader2 } from "lucide-react";
import { requestSegmentSummary } from "@/app/lib/api";
import { createAiSessionId } from "@/app/lib/ai-session";
import { LIVE_SUMMARY_INTERVAL_MS, liveBatchLength, liveContext, liveSummaryIssue, type LiveSummaryIssue } from "@/app/lib/live-summary-status";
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
  const seen = useRef(new Set<string>());
  const buffer = useRef("");
  const queued = useRef<string | null>(null);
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
    // Extension snapshots roll over, so an array offset can silently stall.
    const ids = new Set(pending.map(segment => segment.id));
    const fresh = pending.filter(segment => !seen.current.has(segment.id));
    seen.current = ids;
    if (fresh.length) {
      if (!buffer.current && !queued.current && nextAt.current < Date.now()) {
        nextAt.current = Date.now() + LIVE_SUMMARY_INTERVAL_MS;
      }
      const lines = fresh.map(segment => `${segment.speaker}: ${segment.text}`).join("\n");
      buffer.current += (buffer.current ? "\n" : "") + lines;
    }
    if (busy || (issue && !issue.automatic) || (!queued.current && !buffer.current)) return;
    const wait = Math.max(nextAt.current, issue?.retryAt ?? 0) - Date.now();
    if (wait > 0) {
      const timer = setTimeout(() => setTick(value => value + 1), wait);
      return () => clearTimeout(timer);
    }
    if (!queued.current) {
      const cut = liveBatchLength(buffer.current);
      queued.current = buffer.current.slice(0, cut).trim();
      buffer.current = buffer.current.slice(cut).trimStart();
    }
    const batch = queued.current;
    nextAt.current = Date.now() + LIVE_SUMMARY_INTERVAL_MS;
    setBusy(true);
    const sessionId = session.current ??= createAiSessionId("live");
    void requestSegmentSummary(batch, sessionId, liveContext(insights.slice(-3)), { kind: "extension", id: extensionSessionId })
      .then(summary => {
        if (!mounted.current) return;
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
            AI tóm tắt theo nhịp 30 giây khi có lời mới.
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
