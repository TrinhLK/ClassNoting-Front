import { NextResponse } from "next/server";
import { verifyExtensionAuth } from "@/app/lib/extension-auth";
import { getExtSession, loadExtHistory } from "@/app/lib/ext-sessions";
import { finalizeExtSession, type WebRecording } from "@/app/lib/ext-finalize";
import { ownsAudioUrl } from "@/app/lib/runpod-server";

/** Owner-only metadata for the web tab recorder linked to an extension session. */
export async function GET(req: Request) {
  const auth = await verifyExtensionAuth(req);
  if (auth instanceof NextResponse) return auth;
  const params = new URL(req.url).searchParams;
  const id = params.get("sessionId") || "";
  if (!/^[\w-]{1,160}$/.test(id)) return NextResponse.json({ error: "Invalid session" }, { status: 400 });
  const session = await getExtSession(id);
  if (!session || session.ownerUid !== auth.uid) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const headers = { "Cache-Control": "no-store" };
  if (params.get("view") === "live") {
    return NextResponse.json({
      status: session.status,
      presence: session.attendanceObservations?.at(-1) ?? null,
      chatMessages: session.chatMessages,
    }, { headers });
  }
  const history = await loadExtHistory(session);
  return NextResponse.json({
    title: history.title, meetingUrl: history.meetingUrl, provider: history.provider,
    participants: history.participants, chatMessages: history.chatMessages,
    attendanceObservations: history.attendanceObservations || [],
  }, { headers });
}

export async function POST(req: Request) {
  const auth = await verifyExtensionAuth(req);
  if (auth instanceof NextResponse) return auth;
  let body;
  try { body = await req.json(); } catch {
    return NextResponse.json({ error: "Dữ liệu bản ghi không hợp lệ." }, { status: 400 });
  }
  const { sessionId, title, createdAt, duration, audioUrl, segments, speakers, summary, objectives, language, recordingDraftId } = body ?? {};
  if (typeof sessionId !== "string" || !/^[\w-]{1,160}$/.test(sessionId)
    || typeof title !== "string" || !Number.isFinite(createdAt) || !Number.isFinite(duration) || duration < 0
    || typeof audioUrl !== "string" || !ownsAudioUrl(audioUrl, auth.uid)
    || (recordingDraftId !== undefined && (typeof recordingDraftId !== "string" || !/^[\w-]{1,160}$/.test(recordingDraftId)))
    || !Array.isArray(segments) || segments.some(s => !s || typeof s.id !== "string" || typeof s.text !== "string"
      || typeof s.speakerId !== "string" || !Number.isFinite(s.start) || !Number.isFinite(s.end))
    || !Array.isArray(speakers) || speakers.some(s => !s || typeof s.id !== "string" || typeof s.name !== "string")) {
    return NextResponse.json({ error: "Dữ liệu bản ghi không hợp lệ." }, { status: 400 });
  }
  const session = await getExtSession(sessionId);
  if (!session || session.ownerUid !== auth.uid) return NextResponse.json({ error: "Không tìm thấy phiên Meet." }, { status: 404 });
  const recording: WebRecording = {
    title, createdAt, duration, audioUrl, segments, speakers,
    ...(recordingDraftId ? { recordingDraftId } : {}),
    ...(typeof summary === "string" ? { summary } : {}),
    ...(typeof objectives === "string" ? { objectives } : {}),
    ...(language === "vi" || language === "en" ? { language } : {}),
  };
  try {
    const result = await finalizeExtSession(session, auth.uid, recording);
    return NextResponse.json({ meetingId: result.meetingId });
  } catch (error) {
    if ((error as { code?: number }).code === 9) {
      return NextResponse.json({ error: "Bản ghi Meet đã có audio hoặc vừa thay đổi. Hãy kiểm tra trước khi lưu lại." }, { status: 409 });
    }
    console.error("[extension/recording] Unable to save recording", error);
    return NextResponse.json({ error: "Không thể lưu bản ghi Meet." }, { status: 500 });
  }
}
