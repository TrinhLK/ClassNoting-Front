"use client";
import { useSyncExternalStore } from "react";
import type { SummaryProgress } from "./summary-progress";

/**
 * Summaries started from this tab. A job exists from the moment the user picks a template,
 * before any request, so every screen can show "processing" and lock edits right away.
 */
export type SummaryJob = {
  meetingId: string;
  operationId: string;
  templateName: string;
  startedAt: number;
  controller: AbortController;
};

let jobs: ReadonlyMap<string, SummaryJob> = new Map();
const listeners = new Set<() => void>();

function publish(next: Map<string, SummaryJob>) {
  jobs = next;
  listeners.forEach((listener) => listener());
}

/** Returns undefined when this tab is already summarizing the meeting. */
export function beginSummaryJob(meetingId: string, templateName: string) {
  if (jobs.has(meetingId)) return undefined;
  const job: SummaryJob = {
    meetingId,
    templateName,
    operationId: crypto.randomUUID(),
    startedAt: Date.now(),
    controller: new AbortController(),
  };
  publish(new Map(jobs).set(meetingId, job));
  return job;
}

export function getSummaryJob(meetingId: string) {
  return jobs.get(meetingId);
}

export function endSummaryJob(job: SummaryJob) {
  if (jobs.get(job.meetingId) !== job) return;
  const next = new Map(jobs);
  next.delete(job.meetingId);
  publish(next);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSummaryJob(meetingId: string | undefined) {
  return useSyncExternalStore(
    subscribe,
    () => (meetingId ? jobs.get(meetingId) : undefined),
    () => undefined,
  );
}

/** The meeting as the user should see it: "processing" as soon as this tab starts a job. */
export function withSummaryJob<T extends { status: string; summaryProgress?: SummaryProgress }>(
  meeting: T,
  job: SummaryJob | undefined,
): T {
  if (!job || meeting.summaryProgress?.operationId === job.operationId) return meeting;
  return {
    ...meeting,
    status: "summarizing",
    summaryProgress: {
      operationId: job.operationId,
      stage: "preparing",
      startedAt: job.startedAt,
      updatedAt: job.startedAt,
      templateName: job.templateName,
    },
  };
}
