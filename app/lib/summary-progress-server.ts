import { getAdminDb } from './firebase-admin';
import type { SummaryStage } from './summary-progress';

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
    tx.update(ref, { summaryProgress: { ...meeting.summaryProgress, stage, updatedAt: Date.now() } });
    return true;
  });
}

/** True while the run is still the meeting's current one and was not cancelled. */
export async function isSummaryOperationActive(meetingId: string, uid: string, operationId: string) {
  const meeting = (await getAdminDb().collection('meetings').doc(meetingId).get()).data();
  return meeting?.userId === uid && meeting.summaryProgress?.operationId === operationId
    && meeting.summaryProgress?.stage !== 'cancelled';
}
