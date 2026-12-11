"use client";

import { useEffect, useRef, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { subscribeToActiveMeetings, finishTranscriptionJob } from "../lib/db";
import type { Meeting, Segment, Speaker } from "../lib/db";
import { checkJobStatusOnce, type RunPodJobStatus } from "../lib/api";
import { parseTranscriptFile } from "../lib/parser";
import { formatWords, formatTranscriptText } from "../lib/utils";
import { MEETING_STATUS } from "../lib/constants";

const POLL_INTERVAL_MS = 5_000;
const JOB_WAIT_MS = 30 * 60 * 1_000;
const TERMINAL_FAILURES = ["FAILED", "CANCELLED", "TIMED_OUT"];
const SPEAKER_COLORS = [
  "bg-indigo-50 text-indigo-700 border-indigo-200",
  "bg-emerald-50 text-emerald-700 border-emerald-200",
  "bg-orange-50 text-orange-700 border-orange-200",
  "bg-pink-50 text-pink-700 border-pink-200",
];

function parseJobOutput(output: NonNullable<RunPodJobStatus["output"]>): { segments: Segment[]; speakers: Speaker[] } {
  const source = Array.isArray(output.transcript) ? output.transcript : (output.segments ?? output);
  const rows = Array.isArray(source) ? source : [];
  if (rows.length === 0 && typeof output.transcript === "string") {
    return parseTranscriptFile(formatTranscriptText(output.transcript));
  }
  const segments = rows.flatMap((row, index): Segment[] => {
    if (typeof row?.text !== "string" || !row.text.trim()) return [];
    const speakerId = String(row.speakerId ?? row.speaker ?? "SPEAKER_00");
    return [{
      ...row,
      id: typeof row.id === "string" ? row.id : String(index),
      speakerId,
      start: typeof row.start === "number" ? row.start : 0,
      end: typeof row.end === "number" ? row.end : 0,
      text: formatTranscriptText(row.text),
      words: formatWords(Array.isArray(row.words) ? row.words : []),
    }];
  });
  const speakers = [...new Set(segments.map(segment => segment.speakerId))].map((id, index) => ({
    id,
    name: `Người nói ${index + 1}`,
    color: SPEAKER_COLORS[index % SPEAKER_COLORS.length],
  }));
  return { segments, speakers };
}

function isSizeError(error: unknown) {
  return error instanceof Error && /(?:maximum (?:allowed )?size|maximum request size|document.{0,80}(?:too large|size limit)|(?:1048576|1 MiB))/i.test(error.message);
}

export default function PollingManager({ onUpdate }: { onUpdate: () => void }) {
  const { user } = useAuth();
  const uid = user?.uid;
  const activeJobsRef = useRef<Meeting[]>([]);
  const inFlight = useRef(new Set<string>());
  const onUpdateRef = useRef(onUpdate);
  const [hasActiveJobs, setHasActiveJobs] = useState(false);

  useEffect(() => { onUpdateRef.current = onUpdate; }, [onUpdate]);
  useEffect(() => {
    if (!uid) return;
    return subscribeToActiveMeetings(uid, (meetings) => {
      activeJobsRef.current = meetings;
      setHasActiveJobs(meetings.some(meeting => meeting.jobId && !meeting.isDeleted));
    });
  }, [uid]);

  useEffect(() => {
    if (!uid || !hasActiveJobs) return;
    let stopped = false;
    const pending = inFlight.current;

    const poll = async (meeting: Meeting) => {
      const { jobId } = meeting;
      if (meeting.userId !== uid || meeting.isDeleted || !jobId || pending.has(jobId)) return;
      pending.add(jobId);

      const finish = async (updates: Partial<Meeting>) => {
        if (!stopped && await finishTranscriptionJob(meeting, jobId, updates)) onUpdateRef.current();
      };
      const fail = (errorMessage: string) => finish({ status: MEETING_STATUS.FAILED, errorMessage });
      const timedOut = Date.now() - (meeting.jobStartedAt || meeting.createdAt) > JOB_WAIT_MS;

      try {
        let job: RunPodJobStatus;
        try {
          job = await checkJobStatusOnce(jobId);
        } catch (error) {
          if ((error as { code?: string })?.code === "ASR_RESULT_UNAVAILABLE") {
            await fail("RunPod không còn kết quả cho tác vụ này.");
          } else if (timedOut) {
            await fail("Không xác minh được trạng thái phiên âm trong thời gian chờ (30 phút).");
          }
          // A failed status request does not indicate that RunPod stopped processing.
          return;
        }

        const status = job.status.toUpperCase();
        const outputStatus = typeof job.output?.status === "string" ? job.output.status.toUpperCase() : "";
        if (TERMINAL_FAILURES.includes(status) || TERMINAL_FAILURES.includes(outputStatus) || outputStatus === "ERROR") {
          await fail("Dịch vụ RunPod báo tác vụ phiên âm không thành công.");
          return;
        }
        if (status !== "COMPLETED") {
          if (timedOut) await fail("Tác vụ phiên âm vượt quá thời gian chờ (30 phút).");
          return;
        }
        if (!job.output) {
          await fail("RunPod đã kết thúc tác vụ nhưng không còn kết quả phiên âm.");
          return;
        }

        const { segments, speakers } = parseJobOutput(job.output);
        if (!segments.length) {
          await fail("RunPod đã kết thúc tác vụ nhưng transcript rỗng.");
          return;
        }

        const completed: Partial<Meeting> = {
          status: MEETING_STATUS.TRANSCRIBED,
          segments,
          speakers,
          duration: segments.at(-1)?.end || 0,
        };
        try {
          await finish(completed);
        } catch (error) {
          if (!isSizeError(error)) throw error;
          try {
            await finish({ ...completed, segments: segments.map(({ words, ...segment }) => segment) });
          } catch (fallbackError) {
            if (!isSizeError(fallbackError)) throw fallbackError;
            await fail("Kết quả phiên âm vượt quá giới hạn lưu trữ của cuộc họp.");
          }
        }
      } catch (error) {
        console.warn("[transcription] Could not save job outcome", {
          meetingId: meeting.id,
          code: (error as { code?: string })?.code,
        });
      } finally {
        pending.delete(jobId);
      }
    };

    const timer = setInterval(() => {
      for (const meeting of activeJobsRef.current) void poll(meeting);
    }, POLL_INTERVAL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [uid, hasActiveJobs]);

  return null;
}
