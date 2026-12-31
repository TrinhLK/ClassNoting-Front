import { getAdminDb } from './firebase-admin';
import { FieldValue } from '@ljoukov/firebase-admin-cloudflare/firestore';
import type { SummaryStage } from './summary-progress';
import type { WordSource } from './docx/wordTemplate';

/**
 * Ignore late callbacks from a previous report, and never touch another owner's meeting.
 * Returns false when this run is no longer the meeting's current one or the user cancelled it.
 */
export async function updateSummaryStage(meetingId: string, uid: string, operationId: string, stage: SummaryStage) {
  const ref = getAdminDb().collection('meetings').doc(meetingId);
  return getAdminDb().runTransaction(async tx => {
    const meeting = (await tx.get(ref)).data();
    if (meeting?.userId !== uid || meeting.summaryProgress?.operationId !== operationId) return false;
    if (meeting.summaryProgress?.stage === 'cancelled') return false;
    tx.update(ref, {
      summaryProgress: { ...meeting.summaryProgress, stage, updatedAt: Date.now() },
      // The tab that would have reported the failure may be closed.
      ...(stage === 'failed' && meeting.status === 'summarizing'
        ? { status: meeting.summary?.trim() ? 'completed' : 'failed' } : {}),
    });
    return true;
  });
}

/** True while the run is still the meeting's current one and was not cancelled. */
export async function isSummaryOperationActive(meetingId: string, uid: string, operationId: string) {
  const meeting = (await getAdminDb().collection('meetings').doc(meetingId).get()).data();
  return meeting?.userId === uid && meeting.summaryProgress?.operationId === operationId
    && meeting.summaryProgress?.stage !== 'cancelled';
}

export type SummarySave = { wordSource?: WordSource; recordingSaved?: boolean };

/** Accepts only what the browser is allowed to attach to a report: its own Word template file. */
export function parseSummarySave(value: unknown, uid: string): SummarySave | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { wordSource, recordingSaved } = value as Record<string, unknown>;
  const save: SummarySave = { recordingSaved: recordingSaved === true };
  if (wordSource === undefined) return save;
  const { path, name, formIndex } = (wordSource ?? {}) as Record<string, unknown>;
  // Not saving here is safe: the browser saves the report itself, as it did before.
  if (typeof path !== 'string' || !path.startsWith(`users/${uid}/uploads/word/`) || path.length > 500
    || typeof name !== 'string' || name.length > 500
    || (formIndex !== undefined && !Number.isSafeInteger(formIndex))) return undefined;
  return { ...save, wordSource: { path, name, ...(formIndex === undefined ? {} : { formIndex: formIndex as number }) } };
}

/** Saves the finished report. Returns false when the run was cancelled or replaced meanwhile. */
export async function saveSummaryResult(meetingId: string, uid: string, operationId: string, summary: string, save: SummarySave) {
  const ref = getAdminDb().collection('meetings').doc(meetingId);
  return getAdminDb().runTransaction(async tx => {
    const meeting = (await tx.get(ref)).data();
    if (meeting?.userId !== uid || meeting.summaryProgress?.operationId !== operationId) return false;
    if (meeting.summaryProgress.stage === 'cancelled') return false;
    const now = Date.now();
    tx.update(ref, {
      summary,
      status: 'completed',
      summaryProgress: { ...meeting.summaryProgress, stage: 'completed', updatedAt: now },
      summaryWordTemplate: save.wordSource ?? FieldValue.delete(),
      summaryDocx: FieldValue.delete(),
      summaryNeedsReview: false,
      errorMessage: FieldValue.delete(),
      ...(save.recordingSaved ? { recordingSavedAt: now } : {}),
    });
    return true;
  });
}
