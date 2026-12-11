import { useEffect, useState } from "react";
import { useAuth } from "../context/AuthContext";
import type { ChatMessage } from "../lib/mockData";
import type { AttendanceObservation } from "../lib/attendance";
import type { ExtSessionStatus } from "../lib/ext-sessions";

interface LiveActivity {
  status: ExtSessionStatus;
  chatMessages: ChatMessage[];
  presence: AttendanceObservation | null;
}

export function useMeetLiveActivity(sessionId: string) {
  const { user } = useAuth();
  const [state, setState] = useState<{ sessionId: string; ownerUid: string; data: LiveActivity | null; error: boolean; presenceFresh: boolean }>();

  useEffect(() => {
    if (!sessionId || !user) return;
    const ownerUid = user.uid;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const token = await user.getIdToken();
        if (controller.signal.aborted) return;
        const params = new URLSearchParams({ sessionId, view: "live" });
        const response = await fetch(`/api/extension/recording?${params}`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
        });
        if (!response.ok) throw new Error("Không thể cập nhật hoạt động Meet.");
        const data = await response.json() as LiveActivity;
        if (controller.signal.aborted) return;
        const presenceFresh = !!data.presence && Date.now() - data.presence.at <= 15_000;
        setState({ sessionId, ownerUid, data, error: false, presenceFresh });
        if (data.status === "ended") return;
      } catch {
        if (controller.signal.aborted) return;
        setState(current => ({
          sessionId, ownerUid,
          data: current?.sessionId === sessionId && current.ownerUid === ownerUid ? current.data : null,
          error: true, presenceFresh: false,
        }));
      }
      timer = setTimeout(refresh, 2000);
    };
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [sessionId, user]);

  return user && state?.ownerUid === user.uid && state.sessionId === sessionId ? state : undefined;
}
