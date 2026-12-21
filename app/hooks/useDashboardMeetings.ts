"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Meeting } from "../lib/db";
import { readDashboardMeetings, readSavedMeeting } from "../lib/db/dashboard-meetings";
import { readStoredDashboard, storeDashboard } from "../lib/db/dashboard-cache";
import type { DraftMeta } from "../lib/indexedDB";
import { meetingExtensionSessionId } from "../lib/meeting-extension";
import { DRAFT_RETENTION_MS, isSavedDraft } from "../lib/draft-retention";

export type DraftBackup = { draft: DraftMeta; meetingId: string; expiresAt: number };

const REFRESH_MS = 30_000;
let recentList: { uid: string; meetings: Meeting[]; at: number } | undefined;

export function useDashboardMeetings(uid: string | undefined, refreshSignal: number, onDrafts?: (count: number) => void) {
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [backups, setBackups] = useState<DraftBackup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [listUid, setListUid] = useState<string | undefined>(uid);
  const cloud = useRef<Meeting[]>([]);
  const drafts = useRef<DraftMeta[]>([]);
  const draftEvidence = useRef(new Map<string, Meeting>());
  const evidenceRun = useRef(0);
  const refreshCloud = useRef<() => void>(() => {});
  const deleting = useRef(new Set<string>());
  const activeUid = useRef(uid);
  activeUid.current = uid;
  const notify = useRef(onDrafts);
  notify.current = onDrafts;

  const publish = useCallback(() => {
    const pending: DraftMeta[] = [];
    const retained: DraftBackup[] = [];
    for (const draft of drafts.current) {
      const matches = cloud.current.filter(meeting => {
        const evidence = draftEvidence.current.get(meeting.id);
        return isSavedDraft(draft, evidence ? { ...meeting, segments: evidence.segments } : meeting);
      });
      const meeting = matches.length === 1 ? matches[0] : undefined;
      if (!meeting) {
        // A saved meeting being re-summarized keeps its single card: the draft stays hidden.
        const summarizing = cloud.current.some(item => isSavedDraft(draft, item, { whileSummarizing: true }));
        if (!summarizing) pending.push(draft);
        continue;
      }
      const savedAt = meeting.recordingSavedAt;
      const expiresAt = typeof savedAt === "number" && Number.isFinite(savedAt) && savedAt > 0
        ? savedAt + DRAFT_RETENTION_MS
        : draft.cleanup?.meetingId === meeting.id ? draft.cleanup.expiresAt : 0;
      retained.push({ draft, meetingId: meeting.id, expiresAt });
    }
    setBackups(retained);

    const linkedDrafts = new Set(pending.map(meetingExtensionSessionId).filter(Boolean));
    const items = new Map<string, Meeting>(pending.map(m => [m.id, m]));
    for (const meeting of cloud.current) {
      const evidence = draftEvidence.current.get(meeting.id);
      if (!meeting.isDeleted && !meeting.audioUrl && !meeting.duration && evidence && !evidence.segments?.length
        && linkedDrafts.has(meetingExtensionSessionId(meeting))) continue;
      items.set(meeting.id, meeting);
    }
    setMeetings([...items.values()].filter(m => !m.isMinuteOnly || m.isDeleted).sort((a, b) => b.createdAt - a.createdAt));
  }, []);

  const loadDraftEvidence = useCallback(async (owner: string) => {
    const run = ++evidenceRun.current;
    const local = drafts.current;
    if (!local.length) return;
    const candidates = cloud.current.filter(meeting => !meeting.isDeleted && local.some(draft => {
      if (isSavedDraft(draft, meeting)) return false;
      const session = meetingExtensionSessionId(draft);
      return (!meeting.audioUrl && !meeting.duration && !!session && session === meetingExtensionSessionId(meeting))
        || (meeting.status === "completed" && !!meeting.audioUrl && !meeting.recordingDraftId
          && meeting.createdAt === draft.createdAt && meeting.duration === draft.duration && draft.duration > 0);
    }));
    if (!candidates.length) return;
    const loaded = await Promise.allSettled(candidates.map(meeting => readSavedMeeting(meeting.id)));
    if (activeUid.current !== owner || run !== evidenceRun.current) return;
    for (const result of loaded) {
      if (result.status === "fulfilled" && result.value?.userId === owner) {
        draftEvidence.current.set(result.value.id, result.value);
      }
    }
    publish();
  }, [publish]);

  const removeBackup = useCallback(async ({ draft, meetingId, expiresAt }: DraftBackup, automatic = false) => {
    if (activeUid.current !== draft.userId || deleting.current.has(draft.id)) return false;
    deleting.current.add(draft.id);
    try {
      const meeting = await readSavedMeeting(meetingId);
      if (activeUid.current !== draft.userId || !meeting || !isSavedDraft(draft, meeting)) return false;
      if (automatic && Math.max(expiresAt, (meeting.recordingSavedAt || 0) + DRAFT_RETENTION_MS) > Date.now()) return false;
      const { deleteDraft } = await import("../lib/indexedDB");
      if (activeUid.current !== draft.userId || !await deleteDraft(draft.id, draft)) return false;
      if (activeUid.current === draft.userId) {
        drafts.current = drafts.current.filter(item => item.id !== draft.id);
        publish();
      }
      return true;
    } finally {
      deleting.current.delete(draft.id);
    }
  }, [publish]);

  useEffect(() => {
    if (recentList?.uid !== uid) recentList = undefined;
    const cached = recentList && Date.now() - recentList.at < REFRESH_MS * 2 ? recentList : undefined;
    // After a reload, paint the list stored on this device while the fresh one is read.
    const stored = !cached && uid ? readStoredDashboard(uid) : undefined;
    cloud.current = cached?.meetings ?? stored ?? [];
    drafts.current = [];
    draftEvidence.current.clear();
    evidenceRun.current++;
    setListUid(uid);
    setError("");
    setLoading(!!uid && !cached && !stored?.length);
    publish();
    if (!uid) return;
    let pending: AbortController | undefined;
    let lastAttempt = 0;
    const fetchList = async (force = false) => {
      if (!force && (pending || document.visibilityState === "hidden" || Date.now() - lastAttempt < 5000)) return;
      pending?.abort();
      const request = new AbortController();
      pending = request;
      lastAttempt = Date.now();
      try {
        const rows = await readDashboardMeetings(uid, request.signal);
        if (request.signal.aborted || activeUid.current !== uid) return;
        cloud.current = rows;
        recentList = { uid, meetings: rows, at: Date.now() };
        storeDashboard(uid, rows);
        publish();
        void loadDraftEvidence(uid);
        setError("");
      } catch {
        if (!request.signal.aborted) setError("Không thể tải danh sách cuộc họp. Vui lòng thử lại.");
      } finally {
        if (pending === request) pending = undefined;
        if (!request.signal.aborted) setLoading(false);
      }
    };
    refreshCloud.current = () => { void fetchList(true); };
    const refreshWhenVisible = () => { void fetchList(); };
    void fetchList(true);
    const timer = window.setInterval(refreshWhenVisible, REFRESH_MS);
    window.addEventListener("focus", refreshWhenVisible);
    window.addEventListener("online", refreshWhenVisible);
    return () => {
      pending?.abort();
      refreshCloud.current = () => {};
      clearInterval(timer);
      window.removeEventListener("focus", refreshWhenVisible);
      window.removeEventListener("online", refreshWhenVisible);
    };
  }, [uid, publish, loadDraftEvidence]);

  const lastRefreshSignal = useRef(refreshSignal);
  useEffect(() => {
    if (lastRefreshSignal.current === refreshSignal) return;
    lastRefreshSignal.current = refreshSignal;
    refreshCloud.current();
  }, [refreshSignal]);

  useEffect(() => {
    if (!uid) return;
    let active = true;
    void import("../lib/indexedDB").then(mod => mod.getAllDraftsMeta(uid)).then(items => {
      if (!active) return;
      drafts.current = items;
      publish();
      void loadDraftEvidence(uid);
      const unsaved = items.filter(draft => !cloud.current.some(meeting => isSavedDraft(draft, meeting, { whileSummarizing: true })));
      if (unsaved.length) notify.current?.(unsaved.length);
    }).catch(err => console.warn("Không thể đọc bản nháp trên máy", err));
    return () => { active = false; };
  }, [uid, refreshSignal, revision, publish, loadDraftEvidence]);

  useEffect(() => {
    if (!backups.length) return;
    let running = false;
    let active = true;
    const check = async () => {
      if (running || !active) return;
      running = true;
      try {
        for (const backup of backups) {
          if (!active || activeUid.current !== backup.draft.userId) break;
          try {
            if (!backup.expiresAt) {
              const meeting = await readSavedMeeting(backup.meetingId);
              if (!active || !meeting || !isSavedDraft(backup.draft, meeting)) continue;
              const { scheduleDraftCleanup } = await import("../lib/indexedDB");
              await scheduleDraftCleanup(backup.draft, meeting.id, Date.now() + DRAFT_RETENTION_MS);
              if (active) setRevision(value => value + 1);
            } else if (backup.expiresAt <= Date.now()) {
              await removeBackup(backup, true);
            }
          } catch {
            // Retry after connectivity returns or the next scheduled check.
          }
        }
      } finally {
        running = false;
      }
    };
    const nextExpiry = Math.min(...backups.map(backup => backup.expiresAt).filter(at => at > Date.now()));
    const expiryTimer = Number.isFinite(nextExpiry) ? setTimeout(check, nextExpiry - Date.now()) : undefined;
    const timer = setInterval(check, 30000);
    void check();
    window.addEventListener("focus", check);
    window.addEventListener("online", check);
    return () => {
      active = false;
      clearTimeout(expiryTimer);
      clearInterval(timer);
      window.removeEventListener("focus", check);
      window.removeEventListener("online", check);
    };
  }, [backups, removeBackup]);

  const refresh = useCallback(() => {
    refreshCloud.current();
    setRevision(value => value + 1);
  }, []);
  const updateTitle = useCallback((id: string, title: string) => {
    const rename = <T extends Meeting>(m: T): T => m.id === id ? { ...m, title } : m;
    cloud.current = cloud.current.map(rename);
    drafts.current = drafts.current.map(rename);
    publish();
  }, [publish]);
  return { meetings: listUid === uid ? meetings : [], backups: listUid === uid ? backups : [],
    removeBackup, loading: listUid !== uid || loading, error: listUid === uid ? error : "", refresh, updateTitle };
}
