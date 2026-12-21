"use client";
import { useCallback, useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import type { User } from "firebase/auth";
import { doc, onSnapshot } from "firebase/firestore";
import { useAuth } from "@/app/context/AuthContext";
import type { Meeting } from "@/app/lib/db";
import { fetchOwnerContent, fetchOwnerSection, getOpeningMeetingTitle, readOwnerMeetingView, type OwnerMeetingView } from "@/app/lib/db/owner-meeting-view";
import { db } from "@/app/lib/firebase";
import { isActiveStatus, MEETING_STATUS } from "@/app/lib/constants";
import { meetingExtensionSessionId } from "@/app/lib/meeting-extension";
import { useMeetingPlayback } from "@/app/hooks/useSharedPlayback";
import { useSummarize } from "@/app/hooks/useSummarize";
import MeetingDetailState from "@/app/components/MeetingDetailState";

export default function MeetingDetailPage() {
  const meetingId = useParams<{ id: string }>()?.id;
  const { user } = useAuth();
  if (!meetingId || !user) return null;
  return <OwnerMeetingPage key={`${user.uid}:${meetingId}`} id={meetingId} user={user} />;
}

function OwnerMeetingPage({ id, user }: { id: string; user: User }) {
  const router = useRouter();
  const [meeting, setMeeting] = useState<OwnerMeetingView | null>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [transcriptRevision, setTranscriptRevision] = useState(0);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        let data = await readOwnerMeetingView(user, id, attempt > 0);
        if (!data) {
          const { getDraftMeta } = await import("@/app/lib/indexedDB");
          const draft = await getDraftMeta(id);
          if (draft?.userId === user.uid) data = draft;
        }
        if (active) setMeeting(data);
      } catch {
        if (active) setError(true);
      }
    }
    void load();
    return () => { active = false; };
  }, [id, user, attempt]);

  const watchActive = meeting && isActiveStatus(meeting.status);
  useEffect(() => {
    if (!watchActive) return;
    let active = true;
    const stop = onSnapshot(doc(db, "meetings", id), { includeMetadataChanges: true }, snapshot => {
      if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
      const data = snapshot.data() as Meeting | undefined;
      if (!data || data.userId !== user.uid) return;
      if (isActiveStatus(data.status)) {
        setMeeting(current => current && { ...current, status: data.status, summaryProgress: data.summaryProgress });
        return;
      }
      stop();
      void readOwnerMeetingView(user, id, true).then(updated => {
        if (!active || !updated) return;
        setMeeting(updated);
        setTranscriptRevision(value => value + 1);
      }).catch(() => {
        if (active) setMeeting(current => current && { ...current, status: data.status,
          summaryProgress: data.summaryProgress, summary: data.summary, errorMessage: data.errorMessage });
      });
    }, () => { /* Keep the current view usable during connection loss. */ });
    return () => { active = false; stop(); };
  }, [id, user, watchActive]);

  if (error || meeting === null) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-4">
        <p className="text-slate-500">{error ? "Không thể tải dữ liệu cuộc họp" : "Cuộc họp không tồn tại"}</p>
        <button className="rounded-lg bg-indigo-600 px-4 py-2 text-white"
          onClick={() => { if (error) { setError(false); setAttempt(value => value + 1); } else router.push("/"); }}>
          {error ? "Thử lại" : "Về Dashboard"}
        </button>
      </div>
    );
  }

  if (!meeting) {
    const title = getOpeningMeetingTitle(id, user.uid);
    return (
      <div className="space-y-4 p-6">
        {title && <h1 className="text-xl font-semibold text-slate-900">{title}</h1>}
        <p role="status" className="text-sm text-slate-500">Đang tải nội dung cuộc họp…</p>
      </div>
    );
  }

  return <OwnerMeetingContent key={transcriptRevision} meeting={meeting} user={user} />;
}

function OwnerMeetingContent({ meeting, user }: { meeting: OwnerMeetingView; user: User }) {
  const router = useRouter();
  const summarize = useSummarize();
  const [draftAudio, setDraftAudio] = useState("");
  const [draftActivity, setDraftActivity] = useState<Partial<Meeting>>();
  const sessionId = meetingExtensionSessionId(meeting);
  const fetchSection = useCallback((query: string, signal: AbortSignal) =>
    fetchOwnerSection(user, meeting.id, query, signal), [user, meeting.id]);
  const playback = useMeetingPlayback(meeting.segments, meeting.playback, fetchSection);

  const loadFullMeeting = useCallback(async (current: Meeting) => {
    const res = await fetchOwnerContent(user, current.id);
    if (!res.ok) throw new Error("Không thể tải đầy đủ nội dung cuộc họp");
    return { ...current, ...await res.json() } as Meeting;
  }, [user]);

  useEffect(() => {
    if (meeting.status !== MEETING_STATUS.DRAFT) return;
    let active = true;
    let blobUrl = "";
    void import("@/app/lib/utils/audio").then(({ resolveAudioUrl }) => resolveAudioUrl(meeting)).then(url => {
      if (!active) {
        if (url.startsWith("blob:")) URL.revokeObjectURL(url);
        return;
      }
      if (url.startsWith("blob:")) blobUrl = url;
      setDraftAudio(url);
    });
    return () => { active = false; if (blobUrl) URL.revokeObjectURL(blobUrl); };
  }, [meeting]);

  useEffect(() => {
    if (meeting.playback || !sessionId) return;
    let active = true;
    void import("@/app/lib/extension-recording-client").then(async ({ loadExtensionActivity }) =>
      loadExtensionActivity(sessionId, await user.getIdToken())).then(activity => {
      if (active) setDraftActivity(activity);
    }).catch(error => console.warn("Không thể tải hoạt động Meet của bản nháp", error));
    return () => { active = false; };
  }, [meeting.playback, sessionId, user]);

  return (
    <MeetingDetailState
      meeting={draftActivity ? { ...meeting, ...draftActivity } : meeting}
      audioSrc={draftAudio || meeting.audioUrl || ""}
      sharedPlayback={meeting.playback ? playback : undefined}
      loadFullMeeting={meeting.playback ? loadFullMeeting : undefined}
      onBack={() => router.push("/")}
      onEdit={() => router.push(`/edit/${meeting.id}`)}
      onSummarize={summarize}
    />
  );
}
