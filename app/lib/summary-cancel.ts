"use client";
import { doc, getDocFromServer, runTransaction } from "firebase/firestore";
import { db } from "./firebase";
import { MEETING_STATUS } from "./constants";
import type { Meeting } from "./db";
import type { SummaryProgress } from "./summary-progress";
import { getSummaryJob } from "./summary-jobs";

/** The run that currently owns the meeting's summary, read from the server. */
export async function readSummaryOwner(meetingId: string) {
  const snapshot = await getDocFromServer(doc(db, "meetings", meetingId));
  return (snapshot.data() as Meeting | undefined)?.summaryProgress;
}

/**
 * Put the meeting back as it was before this run. Only the run that still owns the meeting
 * is touched, so a late cancel cannot undo a newer summary.
 */
export async function markSummaryCancelled(
  meetingId: string,
  operationId: string | undefined,
  fallbackStatus?: string,
) {
  const ref = doc(db, "meetings", meetingId);
  return runTransaction(db, async (transaction) => {
    const meeting = (await transaction.get(ref)).data() as Meeting | undefined;
    if (!meeting) return false;
    const progress = meeting.summaryProgress;
    const owned = operationId ? progress?.operationId === operationId : !progress;
    if (!owned || progress?.stage === "completed" || progress?.stage === "cancelled") return false;
    const restored =
      progress?.previousStatus ||
      fallbackStatus ||
      (meeting.summary?.trim() ? MEETING_STATUS.COMPLETED : MEETING_STATUS.TRANSCRIBED);
    const now = Date.now();
    const cancelled: SummaryProgress = progress
      ? { ...progress, stage: "cancelled", updatedAt: now }
      : { operationId: crypto.randomUUID(), stage: "cancelled", startedAt: now, updatedAt: now };
    transaction.update(ref, {
      status: restored === MEETING_STATUS.SUMMARIZING ? MEETING_STATUS.TRANSCRIBED : restored,
      summaryProgress: cancelled,
    });
    return true;
  });
}

/**
 * Cancel the summary the user sees: stop this tab's request at once, then mark the run
 * cancelled so the server stops the AI call and other tabs unlock.
 */
export async function cancelSummary(meeting: Pick<Meeting, "id" | "summaryProgress">) {
  const job = getSummaryJob(meeting.id);
  job?.controller.abort();
  const operationId = job?.operationId ?? meeting.summaryProgress?.operationId;
  return markSummaryCancelled(meeting.id, operationId);
}
