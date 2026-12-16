"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SharedMeeting } from "../lib/db";
import type { SharedAttendance, SharedChat, SharedTranscriptPage } from "../lib/shared-playback";

type Section<T> = { data?: T; status: "loading" | "ready" | "error" };
type Resource = SharedAttendance | SharedChat | SharedTranscriptPage;
const chatQuery = "view=chat";
const attendanceQuery = "view=participants";

function transcriptQuery(page: number) {
  return `view=transcript&page=${page}`;
}

export type SharedPlaybackControls = ReturnType<typeof useSharedPlayback>;

export function useSharedPlayback(token: string, meeting: SharedMeeting) {
  const [page, setPage] = useState(0);
  const initial = { [transcriptQuery(0)]: { data: { segments: meeting.segments }, status: "ready" as const } };
  const cache = useRef<Record<string, Section<Resource>>>(initial);
  const [sections, setSections] = useState(cache.current);
  const pending = useRef(new Map<string, AbortController>());
  const pageCount = meeting.sharedPlayback?.pageCount ?? 1;

  const load = useCallback(async (query: string) => {
    if (pending.current.has(query) || cache.current[query]?.status === "ready") return;
    const controller = new AbortController();
    pending.current.set(query, controller);
    const update = (section: Section<Resource>) => {
      cache.current = { ...cache.current, [query]: section };
      setSections(cache.current);
    };
    update({ status: "loading" });
    try {
      const response = await fetch(`/api/share/${encodeURIComponent(token)}?${query}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("Shared section unavailable");
      const data = await response.json() as Resource;
      if (!controller.signal.aborted) update({ data, status: "ready" });
    } catch {
      if (!controller.signal.aborted) update({ status: "error" });
    } finally {
      if (pending.current.get(query) === controller) pending.current.delete(query);
    }
  }, [token]);

  useEffect(() => {
    const requests = pending.current;
    return () => {
      requests.forEach(controller => controller.abort());
      requests.clear();
    };
  }, []);

  const prefetchPage = useCallback((index: number) => {
    if (index >= 0 && index < pageCount) void load(transcriptQuery(index));
  }, [pageCount, load]);

  const selectPage = useCallback((index: number) => {
    if (index < 0 || index >= pageCount) return;
    setPage(index);
    prefetchPage(index);
  }, [pageCount, prefetchPage]);

  return {
    page, pageCount, selectPage, prefetchPage,
    loadChat: () => void load(chatQuery),
    loadAttendance: () => void load(attendanceQuery),
    transcript: sections[transcriptQuery(page)] as Section<SharedTranscriptPage> | undefined,
    chat: sections[chatQuery] as Section<SharedChat> | undefined,
    attendance: sections[attendanceQuery] as Section<SharedAttendance> | undefined,
    chatCount: meeting.sharedPlayback?.chatCount ?? null,
    participantCount: meeting.sharedPlayback?.participantCount ?? null,
  };
}
