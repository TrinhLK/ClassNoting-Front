"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { collection, doc, getDocFromServer, onSnapshot, query, where } from "firebase/firestore";
import { db } from "../lib/firebase";
import type { Meeting } from "../lib/db";
import type { DraftMeta } from "../lib/indexedDB";
import { meetingExtensionSessionId } from "../lib/meeting-extension";
import { DRAFT_RETENTION_MS, isSavedDraft } from "../lib/draft-retention";

export type DraftBackup = { draft: DraftMeta; meetingId: string; expiresAt: number };

async function readSavedMeeting(id: string): Promise<Meeting | undefined> {
  const snapshot = await getDocFromServer(doc(db, "meetings", id));
  if (snapshot.exists() && !snapshot.metadata?.hasPendingWrites) {
    return { ...snapshot.data(), id: snapshot.id } as Meeting;
  }
}

export function useDashboardMeetings(uid: string | undefined, refreshSignal: number, onDrafts?: (count: number) => void) {
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [backups, setBackups] = useState<DraftBackup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const cloud = useRef<Meeting[]>([]);
  const drafts = useRef<DraftMeta[]>([]);
  const deleting = useRef(new Set<string>());
  const activeUid = useRef(uid);
  activeUid.current = uid;
  const notify = useRef(onDrafts);
  notify.current = onDrafts;

  const publish = useCallback(() => {
    const pending: DraftMeta[] = [];
    const retained: DraftBackup[] = [];
    for (const draft of drafts.current) {
      const matches = cloud.current.filter(meeting => isSavedDraft(draft, meeting));
      const meeting = matches.length === 1 ? matches[0] : undefined;
      if (!meeting) {
        pending.push(draft);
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
      if (!meeting.isDeleted && !meeting.audioUrl && !meeting.duration && !meeting.segments?.length
        && linkedDrafts.has(meetingExtensionSessionId(meeting))) continue;
      items.set(meeting.id, meeting);
    }
    setMeetings([...items.values()].filter(m => !m.isMinuteOnly || m.isDeleted).sort((a, b) => b.createdAt - a.createdAt));
  }, []);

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
    cloud.current = [];
    drafts.current = [];
    setMeetings([]);
    setBackups([]);
    setError("");
    setLoading(!!uid);
    if (!uid) return;
    let active = true;
    const unsubscribe = onSnapshot(query(collection(db, "meetings"), where("userId", "==", uid)), snapshot => {
      if (!active) return;
      cloud.current = snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id } as Meeting));
      publish();
      setLoading(false);
      setError("");
    }, () => {
      if (!active) return;
      setError("Không thể tải danh sách cuộc họp. Vui lòng kiểm tra kết nối và tải lại trang.");
      setLoading(false);
    });
    return () => { active = false; unsubscribe(); };
  }, [uid, publish]);

  useEffect(() => {
    if (!uid) return;
    let active = true;
    void import("../lib/indexedDB").then(mod => mod.getAllDraftsMeta(uid)).then(items => {
      if (!active) return;
      drafts.current = items;
      publish();
      const unsaved = items.filter(draft => !cloud.current.some(meeting => isSavedDraft(draft, meeting)));
      if (unsaved.length) notify.current?.(unsaved.length);
    }).catch(err => console.warn("Không thể đọc bản nháp trên máy", err));
    return () => { active = false; };
  }, [uid, refreshSignal, revision, publish]);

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

  const refresh = useCallback(() => setRevision(value => value + 1), []);
  const updateTitle = useCallback((id: string, title: string) => {
    const rename = <T extends Meeting>(m: T): T => m.id === id ? { ...m, title } : m;
    cloud.current = cloud.current.map(rename);
    drafts.current = drafts.current.map(rename);
    publish();
  }, [publish]);
  return { meetings, backups, removeBackup, loading, error, refresh, updateTitle };
}
