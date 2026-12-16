"use client";
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { getMeetingByShareId, type SharedMeeting } from "../../lib/db";
import { useSharedPlayback } from "../../hooks/useSharedPlayback";
import MeetingDetailState from "../../components/MeetingDetailState";
import { Loader2, Link } from "lucide-react";

function SharedViewer({ token }: { token: string }) {
  const [result, setResult] = useState<SharedMeeting | null>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    void getMeetingByShareId(token, true).then(
      meeting => { if (active) setResult(meeting ?? null); },
      () => { if (active) setError(true); },
    );
    return () => { active = false; };
  }, [token, attempt]);

  if (error || result === null) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-2 bg-slate-50 px-4 text-center">
        <Link className="mb-2 size-10 text-slate-300" />
        <p className="text-lg font-bold text-slate-800">{error ? "Chưa tải được cuộc họp" : "Không tìm thấy biên bản cuộc họp"}</p>
        {error
          ? <button className="rounded-md px-3 py-2 text-indigo-700" onClick={() => { setError(false); setAttempt(value => value + 1); }}>Thử lại</button>
          : <p className="text-slate-500">Link chia sẻ có thể đã hết hạn hoặc không tồn tại.</p>}
      </div>
    );
  }

  if (!result) {
    return (
      <div role="status" className="flex h-dvh items-center justify-center gap-2 bg-slate-50 text-sm text-slate-600">
        <Loader2 className="size-5 animate-spin text-indigo-600" /> Đang mở cuộc họp…
      </div>
    );
  }
  return <SharedMeetingContent token={token} meeting={result} />;
}

function SharedMeetingContent({ token, meeting }: { token: string; meeting: SharedMeeting }) {
  const playback = useSharedPlayback(token, meeting);
  return (
    <main className="h-dvh min-w-0 overflow-hidden">
      <MeetingDetailState
        meeting={meeting}
        sharedAttendance={meeting.sharedAttendance}
        sharedPlayback={meeting.sharedPlayback ? playback : undefined}
        audioSrc={meeting.audioUrl || ""}
        onBack={() => { window.location.href = "/"; }}
        onEdit={() => {}}
        isReadOnly
      />
    </main>
  );
}

export default function SharedMeetingPage() {
  const { id } = useParams<{ id: string }>();
  return id ? <SharedViewer key={id} token={id} /> : null;
}
