"use client";
import type { User } from "firebase/auth";
import { readOwnerMeetingView } from "./db/owner-meeting-view";
import { SUMMARY_ABANDONED_MS } from "./summary-progress";

const POLL_MS = 5_000;

/**
 * The request was cut off, but the server may still be writing or may already have saved the report.
 * Follow the run over HTTP: "done", "cancelled" (also when replaced), or "failed".
 */
export async function waitForServerSummary(user: User, meetingId: string, run: { operationId: string; startedAt: number }, signal: AbortSignal) {
  let notStarted = 0;
  while (!signal.aborted && Date.now() - run.startedAt < SUMMARY_ABANDONED_MS) {
    const meeting = await readOwnerMeetingView(user, meetingId, true).catch(() => undefined);
    if (meeting) {
      const progress = meeting.summaryProgress;
      if (progress?.operationId !== run.operationId || progress.stage === "cancelled") return "cancelled" as const;
      if (progress.stage === "completed") return "done" as const;
      if (progress.stage === "failed") return "failed" as const;
      // Still "preparing" on a second look: the request never reached the server.
      if (progress.stage === "preparing" && ++notStarted > 1) return "failed" as const;
    }
    await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, POLL_MS);
      signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
    });
  }
  return signal.aborted ? "cancelled" as const : "failed" as const;
}
