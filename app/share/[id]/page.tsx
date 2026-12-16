"use client";
import React, { useState, useEffect } from "react";
import { useParams } from "next/navigation";
import { getMeetingByShareId, type SharedMeeting } from "../../lib/db";
import MeetingDetailState from "../../components/MeetingDetailState";
import { Loader2, Link } from "lucide-react";

export default function SharedMeetingPage() {
  const params = useParams();
  const id = params.id as string;
  const [loaded, setLoaded] = useState<{ key: string; meeting?: SharedMeeting }>();
  const meeting = loaded?.key === id ? loaded.meeting : undefined;

  useEffect(() => {
    if (!id) return;
    let active = true;
    const load = async () => {
      const data = await getMeetingByShareId(id);
      if (active) setLoaded({ key: id, meeting: data });
    };
    void load();
    return () => { active = false; };
  }, [id]);

  if (loaded?.key !== id) {
    return (
      <div className="flex h-dvh items-center justify-center bg-slate-50">
        <Loader2 className="w-8 h-8 animate-spin text-indigo-600" />
      </div>
    );
  }

  if (!meeting) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center bg-slate-50">
        <Link className="w-12 h-12 text-slate-300 mb-4" />
        <div className="text-xl font-bold text-slate-800">Không tìm thấy biên bản cuộc họp</div>
        <p className="text-slate-500 mt-2">Link chia sẻ có thể đã hết hạn hoặc không tồn tại.</p>
      </div>
    );
  }

  return (
    <main className="h-dvh min-w-0 overflow-hidden">
      <MeetingDetailState
        key={id}
        meeting={meeting}
        sharedAttendance={meeting.sharedAttendance}
        audioSrc={meeting.audioUrl || ""}
        onBack={() => { window.location.href = "/"; }}
        onEdit={() => {}}
        isReadOnly
      />
    </main>
  );
}
