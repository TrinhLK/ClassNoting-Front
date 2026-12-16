import { NextResponse } from "next/server";
import { getMinuteBalance } from "@/app/lib/minute-account";
import { getAdminDb } from "@/app/lib/firebase-admin";
import { loadMeetingContent } from "@/app/lib/meeting-content";
import { loadMeetingActivity } from "@/app/lib/meeting-activity";
import { summarizeParticipants } from "@/app/lib/reports/participant-report";
import { readShareAttendance } from "@/app/lib/share-attendance";
import type { Meeting } from "@/app/lib/db";

export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const headers = { "Cache-Control": "no-store" };
  try {
    const { token } = await ctx.params;
    if (!token || token.length > 200) return NextResponse.json({ error: "Not found" }, { status: 404, headers });
    const snapshot = await getAdminDb().collection("meetings").where("shareToken", "==", token).limit(1).get();
    const data = snapshot.docs[0]?.data() as Meeting | undefined;
    if (!data || data.isDeleted) return NextResponse.json({ error: "Not found" }, { status: 404, headers });
    if (!(await getMinuteBalance(data.userId)).canUsePremium) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    const meeting = await loadMeetingContent({ ...data, id: snapshot.docs[0].id });
    const includeAttendance = await readShareAttendance(meeting.id, token);
    const activity = includeAttendance ? await loadMeetingActivity(meeting) : null;
    const sharedAttendance = activity ? summarizeParticipants({ ...meeting, ...activity }) : undefined;
    // Explicit fields for a bearer link. Never return roster IDs or raw observations.
    return NextResponse.json({
      id: meeting.id, title: meeting.title, createdAt: meeting.createdAt,
      duration: meeting.duration, status: meeting.status, isDeleted: false,
      summary: meeting.summary || "", segments: meeting.segments || [],
      speakers: meeting.speakers || [], chatMessages: activity?.chatMessages ?? meeting.chatMessages ?? [],
      audioUrl: meeting.audioUrl || "", isMinuteOnly: !!meeting.isMinuteOnly,
      ...(sharedAttendance ? { sharedAttendance } : {}),
    }, { headers });
  } catch (error) {
    console.error("Unable to load shared meeting", error);
    return NextResponse.json({ error: "Không thể tải cuộc họp" }, { status: 500, headers });
  }
}
