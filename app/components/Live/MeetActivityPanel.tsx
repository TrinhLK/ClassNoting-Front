"use client";

import { useEffect, useRef, useState } from "react";
import { MessageSquare, Users } from "lucide-react";
import { useMeetLiveActivity } from "@/app/hooks/useMeetLiveActivity";
import { participantKey } from "@/app/lib/attendance";
import ChatPanel from "../Meeting/ChatPanel";
import Pagination from "../ui/Pagination";
import { usePagination } from "@/app/hooks/usePagination";

export default function MeetActivityPanel({ sessionId }: { sessionId: string }) {
  const [tab, setTab] = useState<"chat" | "participants">("chat");
  const state = useMeetLiveActivity(sessionId);
  const data = state?.data;
  const presence = data?.presence;
  const participants = presence?.participants ?? [];
  const roster = usePagination(participants, 25);
  const messages = data?.chatMessages ?? [];
  const chatEnd = useRef<HTMLDivElement>(null);
  const lastMessageId = messages.at(-1)?.id;
  useEffect(() => {
    if (tab === "chat" && lastMessageId) chatEnd.current?.scrollIntoView({ block: "nearest" });
  }, [tab, lastMessageId]);

  return (
    <section aria-label="Hoạt động Google Meet" className="flex flex-1 min-h-0 flex-col overflow-hidden rounded-2xl border bg-white">
      <div className="flex shrink-0 border-b bg-slate-50">
        <button type="button" aria-pressed={tab === "chat"} onClick={() => setTab("chat")} className="flex flex-1 items-center justify-center gap-2 px-2 py-3 text-sm text-slate-600 aria-pressed:bg-indigo-50 aria-pressed:font-semibold aria-pressed:text-indigo-700">
          <MessageSquare className="h-4 w-4" /> Chat ({messages.length})
        </button>
        <button type="button" aria-pressed={tab === "participants"} onClick={() => setTab("participants")} className="flex flex-1 items-center justify-center gap-2 px-2 py-3 text-sm text-slate-600 aria-pressed:bg-indigo-50 aria-pressed:font-semibold aria-pressed:text-indigo-700">
          <Users className="h-4 w-4" /> Người tham gia ({participants.length})
        </button>
      </div>
      {state?.error && <p role="status" className="bg-amber-50 px-3 py-2 text-xs text-amber-900">Chưa cập nhật được dữ liệu Meet. Đang thử lại.</p>}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!state ? (
          <p role="status" className="p-4 text-sm text-slate-500">Đang tải hoạt động Meet…</p>
        ) : tab === "chat" ? (
          <>
            <p className="px-4 pt-3 text-xs text-slate-500">Mở khung chat trong tab Google Meet để tiện ích đọc tin nhắn.</p>
            <ChatPanel messages={messages} live />
            <div ref={chatEnd} />
          </>
        ) : (
          <div className="p-4">
            <p className="mb-3 text-xs text-slate-500">
              {!presence ? "Chưa đọc được danh sách. Mở mục Mọi người trong Google Meet."
                : !state.presenceFresh || data?.status !== "live" ? "Danh sách quan sát lần cuối."
                : presence.complete ? "Đang có mặt trong Google Meet."
                : "Đang thấy một phần danh sách. Mở mục Mọi người trong Meet để xem thêm."}
            </p>
            <ul className="divide-y divide-slate-100">
              {roster.visible.map(person => (
                <li key={participantKey(person)} className="flex items-center gap-3 py-2 text-sm text-slate-800">
                  <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-indigo-50 text-xs font-semibold text-indigo-700" aria-hidden="true">
                    {(person.displayName || person.name).charAt(0).toUpperCase()}
                  </span>
                  <span className="min-w-0 break-words">{person.displayName || person.name}</span>
                </li>
              ))}
            </ul>
            <Pagination label="người đang tham gia" page={roster.page} pageCount={roster.pageCount} onChange={roster.setPage} />
          </div>
        )}
      </div>
    </section>
  );
}
