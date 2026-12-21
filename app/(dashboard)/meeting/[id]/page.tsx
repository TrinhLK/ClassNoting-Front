"use client";

import dynamic from "next/dynamic";
import { useParams } from "next/navigation";
import { auth } from "@/app/lib/firebase";
import { readOwnerMeetingView } from "@/app/lib/db/owner-meeting-view";

const loadDetail = () => import("./MeetingDetail");
const MeetingDetail = dynamic(loadDetail, {
  ssr: false,
  loading: () => (
    <p role="status" className="p-6 text-sm text-slate-500">
      Đang mở cuộc họp…
    </p>
  ),
});

let started = "";

/** On a direct visit, ask for the meeting while the detail code is still downloading. */
function startEarly(id: string | undefined) {
  if (!id || typeof window === "undefined" || started === id) return;
  started = id;
  void loadDetail().catch(() => {});
  void auth
    .authStateReady()
    .then(() => {
      const user = auth.currentUser;
      if (user) return readOwnerMeetingView(user, id);
    })
    .catch(() => {});
}

export default function MeetingPage() {
  startEarly(useParams<{ id: string }>()?.id);
  return <MeetingDetail />;
}
