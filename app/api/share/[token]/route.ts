import { NextResponse } from "next/server";
import { getMinuteBalance } from "@/app/lib/minute-account";
import { getAdminDb } from "@/app/lib/firebase-admin";
import { loadMeetingChatContent, loadMeetingContent, loadTranscriptWindow, type PagedMeeting } from "@/app/lib/meeting-content";
import { loadLinkedMeetingChat, loadMeetingActivity } from "@/app/lib/meeting-activity";
import { summarizeParticipants } from "@/app/lib/reports/participant-report";
import { readShareAttendance } from "@/app/lib/share-attendance";
import { SHARED_TRANSCRIPT_WINDOW } from "@/app/lib/shared-playback";

export async function GET(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const headers = { "Cache-Control": "no-store" };
  const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers });
  try {
    const { token } = await ctx.params;
    if (!token || token.length > 200) return json({ error: "Not found" }, 404);
    const params = new URL(req.url).searchParams;
    const view = params.get("view");
    if (view && !["initial", "transcript", "chat", "participants"].includes(view)) return json({ error: "Invalid view" }, 400);
    const snapshot = await getAdminDb().collection("meetings").where("shareToken", "==", token).limit(1).get();
    const doc = snapshot.docs[0];
    const data = doc?.data() as PagedMeeting | undefined;
    if (!data || data.isDeleted) return json({ error: "Not found" }, 404);
    const meeting = { ...data, id: doc.id };
    const pageCount = Math.max(1, Math.ceil(meeting.duration / SHARED_TRANSCRIPT_WINDOW) || 1);

    const page = Number(params.get("page"));
    if (view === "transcript" && (!Number.isSafeInteger(page) || page < 0 || page >= pageCount)) {
      return json({ error: "Invalid page" }, 400);
    }
    const balance = getMinuteBalance(meeting.userId);
    if (view === "initial") {
      const [{ canUsePremium }, includeAttendance, segments] = await Promise.all([
        balance, readShareAttendance(meeting.id, token), loadTranscriptWindow(meeting, 0, SHARED_TRANSCRIPT_WINDOW),
      ]);
      if (!canUsePremium) return json({ error: "Not found" }, 404);
      const chatCount = meeting.contentIndex?.chatCount ?? meeting.chatMessages?.length ?? 0;
      return json({
        ...publicMeeting(meeting),
        segments,
        sharedPlayback: {
          pageCount,
          chatCount: chatCount || (includeAttendance ? null : 0),
          participantCount: includeAttendance ? (meeting.participants?.length || null) : 0,
        },
      });
    }
    if (view === "transcript") {
      const start = page * SHARED_TRANSCRIPT_WINDOW;
      const [{ canUsePremium }, segments] = await Promise.all([
        balance, loadTranscriptWindow(meeting, start, start + SHARED_TRANSCRIPT_WINDOW),
      ]);
      return canUsePremium ? json({ segments }) : json({ error: "Not found" }, 404);
    }

    const [{ canUsePremium }, includeAttendance] = await Promise.all([balance, readShareAttendance(meeting.id, token)]);
    if (!canUsePremium) return json({ error: "Not found" }, 404);
    if (view === "chat") {
      const stored = await loadMeetingChatContent(meeting);
      const chatMessages = includeAttendance ? await loadLinkedMeetingChat(meeting, stored) : stored;
      return json({ chatMessages });
    }
    if (view === "participants" && !includeAttendance) return json({ error: "Not found" }, 404);

    const full = await loadMeetingContent(meeting);
    const activity = includeAttendance ? await loadMeetingActivity(full) : null;
    const sharedAttendance = activity ? summarizeParticipants({ ...full, ...activity }) : undefined;
    const chatMessages = activity?.chatMessages ?? full.chatMessages ?? [];
    if (view === "participants") {
      return json({ sharedAttendance, totalComments: chatMessages.filter(message => message.text.trim()).length });
    }

    // Keep the original response available for links already open on older clients.
    return json({
      ...publicMeeting(full),
      segments: full.segments || [],
      chatMessages,
      ...(sharedAttendance ? { sharedAttendance } : {}),
    });
  } catch (error) {
    console.error("Unable to load shared meeting", error);
    return json({ error: "Không thể tải cuộc họp" }, 500);
  }
}

function publicMeeting(meeting: PagedMeeting) {
  return {
    id: meeting.id,
    title: meeting.title,
    createdAt: meeting.createdAt,
    duration: meeting.duration,
    status: meeting.status,
    isDeleted: false,
    summary: meeting.summary || "",
    speakers: meeting.speakers || [],
    audioUrl: meeting.audioUrl || "",
    isMinuteOnly: !!meeting.isMinuteOnly,
  };
}
