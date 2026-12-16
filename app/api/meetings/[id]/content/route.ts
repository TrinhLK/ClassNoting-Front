import { NextResponse } from "next/server";
import { getAdminDb } from "@/app/lib/firebase-admin";
import { verifyExtensionAuth } from "@/app/lib/extension-auth";
import { loadMeetingContent, saveMeetingContent } from "@/app/lib/meeting-content";
import { getMinuteBalance } from "@/app/lib/minute-account";
import type { Meeting } from "@/app/lib/db";
import { MEETING_STATUS } from "@/app/lib/constants";
import { getExtSession, loadExtActivity } from "@/app/lib/ext-sessions";
import { meetingExtensionSessionId } from "@/app/lib/meeting-extension";
import { participantKey } from "@/app/lib/attendance";
import { unionById } from "@/app/lib/meeting-merge";
import { computeChatStats } from "@/app/lib/chat-stats";

type Context = { params: Promise<{ id: string }> };

async function readOwnerActivity(meeting: Meeting) {
  const stored = {
    participants: meeting.participants,
    chatMessages: meeting.chatMessages,
    attendanceObservations: meeting.attendanceObservations ?? [],
    chatStats: meeting.chatStats,
  };
  const sessionId = meetingExtensionSessionId(meeting);
  if (!sessionId) return stored;
  try {
    const session = await getExtSession(sessionId);
    if (!session || session.ownerUid !== meeting.userId) return stored;
    const history = await loadExtActivity(session);
    const participants = [...new Map(
      [...history.participants, ...(stored.participants ?? [])].map(person => [participantKey(person), person]),
    ).values()];
    const chatMessages = unionById(stored.chatMessages ?? [], history.chatMessages)
      .sort((a, b) => a.timestamp - b.timestamp);
    const attendanceObservations = unionById(stored.attendanceObservations, history.attendanceObservations)
      .sort((a, b) => a.at - b.at);
    return { participants, chatMessages, attendanceObservations, chatStats: computeChatStats(chatMessages, participants) };
  } catch (error) {
    console.warn("[meeting/content] Cannot load linked extension activity", sessionId, error);
    return stored;
  }
}

export async function GET(req: Request, ctx: Context) {
  const { id } = await ctx.params;
  const snap = await getAdminDb().collection("meetings").doc(id).get();
  const meeting = snap.data() as Meeting | undefined;
  if (!meeting) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const shareToken = new URL(req.url).searchParams.get("shareToken");
  const isShared = Boolean(shareToken && shareToken === meeting.shareToken);
  if (!isShared) {
    const auth = await verifyExtensionAuth(req);
    if (auth instanceof NextResponse) return auth;
    if (auth.uid !== meeting.userId) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  } else if (!(await getMinuteBalance(meeting.userId)).canUsePremium) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const full = await loadMeetingContent(meeting);
  const activity = isShared
    ? { participants: full.participants, chatMessages: full.chatMessages }
    : await readOwnerActivity(full);
  return NextResponse.json({ segments: full.segments, speakers: full.speakers, ...activity }, {
    headers: { "Cache-Control": "no-store" },
  });
}
export async function PUT(req: Request, ctx: Context) {
  const auth = await verifyExtensionAuth(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await ctx.params;
  const snap = await getAdminDb().collection("meetings").doc(id).get();
  const meeting = snap.data() as Meeting | undefined;
  if (!meeting || meeting.userId !== auth.uid) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = await req.json();
  if (!Array.isArray(body.segments) || !Array.isArray(body.speakers)) return NextResponse.json({ error: "Invalid content" }, { status: 400 });
  if (typeof body.transcriptionJobId === "string") {
    if (!meeting.contentPaged || meeting.jobId !== body.transcriptionJobId || meeting.isDeleted || meeting.status !== MEETING_STATUS.TRANSCRIBING) {
      return NextResponse.json({ error: "Transcription job changed" }, { status: 409 });
    }
    const duration = body.segments.at(-1)?.end;
    if (!Number.isFinite(duration)) return NextResponse.json({ error: "Invalid transcript" }, { status: 400 });
    try {
      const full = await loadMeetingContent(meeting);
      await saveMeetingContent({
        ...full,
        segments: body.segments,
        speakers: body.speakers,
        duration,
        status: MEETING_STATUS.TRANSCRIBED,
        errorMessage: "",
        summaryNeedsReview: !!full.summary,
      }, snap.updateTime);
      return NextResponse.json({ ok: true });
    } catch (error) {
      if ((error as { code?: number }).code === 9) {
        return NextResponse.json({ error: "Meeting changed while saving" }, { status: 409 });
      }
      throw error;
    }
  }
  const editable: Partial<Meeting> = {};
  for (const key of ["summary", "objectives", "title"] as const) {
    if (typeof body[key] === "string") editable[key] = body[key];
  }
  if (Array.isArray(body.actionItems)) editable.actionItems = body.actionItems;
  const full = await loadMeetingContent(meeting);
  await saveMeetingContent({ ...full, ...editable, segments: body.segments, speakers: body.speakers, chatMessages: body.chatMessages || full.chatMessages });
  return NextResponse.json({ ok: true });
}
