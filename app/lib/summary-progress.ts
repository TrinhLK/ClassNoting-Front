export type SummaryStage = 'preparing' | 'naming' | 'generating' | 'saving' | 'completed' | 'failed' | 'cancelled';
export type SummaryProgress = {
  operationId: string;
  stage: SummaryStage;
  startedAt: number;
  updatedAt: number;
  templateName?: string;
  /** Status to return to if the user cancels this run. */
  previousStatus?: string;
};

const FINISHED: SummaryStage[] = ['completed', 'failed', 'cancelled'];

/** The client gives up after 7 minutes; past this a run whose tab closed is abandoned. */
export const SUMMARY_ABANDONED_MS = 8 * 60 * 1000;

/** A summary is running when the meeting says so and its latest run has not finished or been abandoned. */
export function isSummaryRunning(meeting: { status?: string; summaryProgress?: SummaryProgress }, now = Date.now()) {
  const progress = meeting.summaryProgress;
  if (progress && (FINISHED.includes(progress.stage) || now - progress.startedAt > SUMMARY_ABANDONED_MS)) return false;
  return meeting.status === 'summarizing' || !!progress;
}

export function summaryProgressView(progress: SummaryProgress | undefined, status: string, now = Date.now()) {
  if (!progress && status !== 'summarizing') return null;
  const stage = progress?.stage || 'preparing';
  const end = progress && FINISHED.includes(stage) ? progress.updatedAt : now;
  const elapsed = progress ? Math.max(0, Math.floor((end - progress.startedAt) / 1000)) : null;
  const interrupted = !FINISHED.includes(stage) && elapsed !== null && elapsed >= 7 * 60;
  const completedSteps = stage === 'completed' ? 3 : stage === 'saving' ? 2 : stage === 'generating' ? 1 : 0;
  const labels: Record<SummaryStage, string> = {
    preparing: 'Chuẩn bị nội dung', naming: 'Đối chiếu tên người nói',
    generating: 'Đang chờ AI tạo biên bản', saving: 'Đang lưu kết quả',
    completed: 'Đã hoàn thành', failed: 'Tóm tắt chưa hoàn tất', cancelled: 'Đã huỷ tóm tắt',
  };
  return { label: interrupted ? 'Quá thời gian chờ — hãy kiểm tra và thử lại'
      : !progress ? 'Đang tóm tắt — chưa có dữ liệu tiến độ' : labels[stage],
    elapsed, completedSteps, percent: Math.floor(completedSteps / 3 * 100),
    indeterminate: !progress || interrupted || stage === 'failed' || stage === 'cancelled',
    needsAttention: interrupted || stage === 'failed' };
}
