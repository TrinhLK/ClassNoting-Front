"use client";
import { AlignLeft, Sparkles, MessageSquare, Users } from "lucide-react";
import type { MeetingTab } from "@/app/hooks/useMeetingDetail";

interface TabSwitcherProps {
  activeTab: MeetingTab;
  onTabChange: (tab: MeetingTab) => void;
  showChat?: boolean;
  showParticipants?: boolean;
}

export default function TabSwitcher({ activeTab, onTabChange, showChat = false, showParticipants = false }: TabSwitcherProps) {
  return (
    <div className="md:hidden flex bg-white border-b sticky top-0 z-10 shrink-0">
      <button
        onClick={() => onTabChange("transcript")}
        className={`flex-1 py-3 text-xs font-bold uppercase tracking-wide flex items-center justify-center gap-2 transition-all border-b-2 
          ${activeTab === "transcript" ? "border-indigo-600 text-indigo-700 bg-indigo-50/50" : "border-transparent text-slate-500 hover:bg-slate-50"}`}
      >
        <AlignLeft className="w-4 h-4" /> Nội dung
      </button>
      {showChat && (
        <button
          onClick={() => onTabChange("chat")}
          className={`flex-1 py-3 text-xs font-bold uppercase tracking-wide flex items-center justify-center gap-2 transition-all border-b-2
            ${activeTab === "chat" ? "border-emerald-500 text-emerald-700 bg-emerald-50/50" : "border-transparent text-slate-500 hover:bg-slate-50"}`}
        >
          <MessageSquare className="w-4 h-4" /> Chat
        </button>
      )}
      {showParticipants && (
        <button type="button" onClick={() => onTabChange("participants")}
          className={`flex-1 py-3 text-xs font-bold flex items-center justify-center gap-1 border-b-2 ${activeTab === "participants" ? "border-indigo-600 bg-indigo-50 text-indigo-700" : "border-transparent text-slate-500"}`}
        >
          <Users className="h-4 w-4 shrink-0" /> Người tham gia
        </button>
      )}
      <button
        onClick={() => onTabChange("summary")}
        className={`flex-1 py-3 text-xs font-bold uppercase tracking-wide flex items-center justify-center gap-2 transition-all border-b-2
          ${activeTab === "summary" ? "border-orange-500 text-orange-700 bg-orange-50/50" : "border-transparent text-slate-500 hover:bg-slate-50"}`}
      >
        <Sparkles className="w-4 h-4" /> Tóm tắt
      </button>
    </div>
  );
}
