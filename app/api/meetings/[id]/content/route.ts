import { NextResponse } from "next/server";
import { getAdminDb } from "@/app/lib/firebase-admin";
import { verifyExtensionAuth } from "@/app/lib/extension-auth";
import { loadMeetingChatContent, loadMeetingContent, loadTranscriptWindow, saveMeetingContent, type PagedMeeting } from "@/app/lib/meeting-content";
import { getMinuteBalance } from "@/app/lib/minute-account";
import type { Meeting } from "@/app/lib/db";
import { MEETING_STATUS } from "@/app/lib/constants";
import { loadLinkedMeetingChat, loadMeetingActivity } from "@/app/lib/meeting-activity";
import { meetingExtensionSessionId } from "@/app/lib/meeting-extension";
import { summarizeParticipants } from "@/app/lib/reports/participant-report";
import { SHARED_TRANSCRIPT_WINDOW } from "@/app/lib/shared-playback";
import { computeChatStats } from "@/app/lib/chat-stats";

type Context = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Context) {
  const { id } = await ctx.params;
  const params = new URL(req.url).searchParams;
  const view = params.get("view");
  if (view !== null) {
    // Check the token while the meeting is read: both are needed, neither depends on the other.
    const [auth, snap] = await Promise.all([
      verifyExtensionAuth(req),
      getAdminDb().collection("meetings").doc(id).get(),
    ]);
    if (auth instanceof NextResponse) return auth;
    const meeting = snap.data() as PagedMeeting | undefined;
    if (!meeting) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (meeting.userId !== auth.uid) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    return readOwnerView({ ...meeting, id }, view, params);
  }
  const snap = await getAdminDb().collection("meetings").doc(id).get();
  const meeting = snap.data() as Meeting | undefined;
  if (!meeting) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const shareToken = params.get("shareToken");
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
    ? { chatMessages: full.chatMessages }
    : await loadMeetingActivity(full);
  return NextResponse.json({ segments: full.segments, speakers: full.speakers, ...activity }, {
    headers: { "Cache-Control": "no-store" },
  });
}

async function readOwnerView(meeting: PagedMeeting, view: string, params: URLSearchParams) {
  const json = (body: unknown, status = 200) => NextResponse.json(body, {
    status, headers: { "Cache-Control": "private, no-store" },
  });
  const transcriptEnd = meeting.contentPaged
    ? meeting.contentIndex?.transcript.reduce((end, page) => Math.max(end, page.end), 0) ?? 0
    : meeting.segments?.reduce((end, segment) => Math.max(end, segment.end), 0) ?? 0;
  const pageCount = Math.max(1, Math.ceil(Math.max(meeting.duration || 0, transcriptEnd) / SHARED_TRANSCRIPT_WINDOW));
  if (view === "initial") {
    const linked = Boolean(meetingExtensionSessionId(meeting));
    const chatCount = meeting.contentIndex?.chatCount ?? meeting.chatMessages?.length ?? 0;
    const { participants, contentGeneration, sharePreview } = meeting;
    const preview = contentGeneration && sharePreview?.generation === contentGeneration && sharePreview.rows.length
      ? sharePreview.rows.map(row => ({ ...row, end: row.start }))
      : undefined;
    const segments = preview ?? await loadTranscriptWindow(meeting, 0, SHARED_TRANSCRIPT_WINDOW);
    const metadata = { ...meeting, segments };
    delete metadata.attendanceObservations;
    delete metadata.participants;
    delete metadata.chatMessages;
    delete metadata.contentGeneration;
    delete metadata.contentIndex;
    delete metadata.sharePreview;
    delete metadata.diarization;
    return json({
      ...metadata,
      playback: { pageCount, firstPagePreview: Boolean(preview),
        chatCount: linked ? null : chatCount, participantCount: linked ? null : participants?.length ?? 0 },
    });
  }
  if (view === "transcript") {
    const page = Number(params.get("page"));
    if (!params.has("page") || !Number.isSafeInteger(page) || page < 0 || page >= pageCount) {
      return json({ error: "Invalid page" }, 400);
    }
    const start = page * SHARED_TRANSCRIPT_WINDOW;
    return json({ segments: await loadTranscriptWindow(meeting, start, start + SHARED_TRANSCRIPT_WINDOW) });
  }
  if (view === "chat") {
    const chatMessages = await loadLinkedMeetingChat(meeting, await loadMeetingChatContent(meeting));
    return json({ chatMessages, chatStats: meeting.participants?.length ? computeChatStats(chatMessages, meeting.participants) : meeting.chatStats });
  }
  if (view === "participants") {
    const full = await loadMeetingContent(meeting);
    const activity = await loadMeetingActivity(full);
    return json({
      sharedAttendance: summarizeParticipants({ ...full, ...activity }),
      totalComments: activity.chatMessages?.filter(message => message.text.trim()).length ?? 0,
    });
  }
  return json({ error: "Invalid view" }, 400);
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
  if (body.restoreStatus !== undefined) {
    if (!Object.values(MEETING_STATUS).includes(body.restoreStatus) || typeof body.summary !== "string" || meeting.isDeleted) {
      return NextResponse.json({ error: "Invalid backup" }, { status: 400 });
    }
    try {
      const full = await loadMeetingContent(meeting);
      await saveMeetingContent({ ...full, segments: body.segments, speakers: body.speakers,
        summary: body.summary, status: body.restoreStatus, errorMessage: "", jobId: "" }, snap.updateTime);
      return NextResponse.json({ ok: true });
    } catch (error) {
      if ((error as { code?: number }).code === 9) return NextResponse.json({ error: "Meeting changed while saving" }, { status: 409 });
      throw error;
    }
  }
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
