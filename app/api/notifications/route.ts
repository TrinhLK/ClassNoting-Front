import { NextResponse } from "next/server";
import { verifyExtensionAuth } from "@/app/lib/extension-auth";
import { isValidAiSessionId } from "@/app/lib/ai-session";
import { clientSummaryErrors, issueIdPattern, maxNoticeReadBatch } from "@/app/lib/meeting-issues";
import { listMeetingNotices, MeetingIssueError, readAllMeetingNotices, readMeetingNotices, readIssueBody, saveMeetingNotice } from "@/app/lib/meeting-issues-server";
import { checkRateLimit } from "@/app/lib/rate-limit";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(req: Request) {
  const auth = await verifyExtensionAuth(req);
  if (auth instanceof NextResponse) return auth;
  if (!checkRateLimit(`meeting-notice-list:${auth.uid}`, 60, 60_000).allowed) {
    return NextResponse.json({ error: "Vui lòng đợi trước khi tải lại thông báo." }, { status: 429, headers });
  }
  const cursor = new URL(req.url).searchParams.get("cursor");
  if (cursor !== null && !issueIdPattern.test(cursor)) return NextResponse.json({ error: "Trang không hợp lệ." }, { status: 400, headers });
  try {
    return NextResponse.json(await listMeetingNotices(auth.uid, cursor), { headers });
  } catch (error) {
    return replyError(error);
  }
}

export async function POST(req: Request) {
  const auth = await verifyExtensionAuth(req);
  if (auth instanceof NextResponse) return auth;
  try {
    if (!checkRateLimit(`meeting-notice-client:${auth.uid}`, 15, 60_000).allowed) throw new MeetingIssueError("Đã đạt giới hạn lưu thông báo.", 429);
    const input = await readIssueBody(req);
    if (!isValidAiSessionId(input.meetingId) || typeof input.code !== "string" || !Object.hasOwn(clientSummaryErrors, input.code)
      || typeof input.id !== "string" || !issueIdPattern.test(input.id)) {
      throw new MeetingIssueError("Thông báo không hợp lệ.", 400);
    }
    const code = input.code as keyof typeof clientSummaryErrors;
    const notice = await saveMeetingNotice(auth.uid, { id: input.id, meetingId: input.meetingId, action: "full", code, message: clientSummaryErrors[code] });
    if (!notice) throw new MeetingIssueError("Đã đạt giới hạn lưu thông báo.", 429);
    return NextResponse.json(notice, { status: 201, headers });
  } catch (error) {
    return replyError(error);
  }
}

export async function PATCH(req: Request) {
  const auth = await verifyExtensionAuth(req);
  if (auth instanceof NextResponse) return auth;
  try {
    if (!checkRateLimit(`meeting-notice-read:${auth.uid}`, 60, 60_000).allowed) throw new MeetingIssueError("Vui lòng đợi trước khi đánh dấu tiếp.", 429);
    const { all, ids } = await readIssueBody(req);
    if (all === true && ids === undefined) {
      return NextResponse.json(await readAllMeetingNotices(auth.uid), { headers });
    }
    if (all !== undefined || !Array.isArray(ids) || !ids.length || ids.length > maxNoticeReadBatch
      || ids.some(id => typeof id !== "string" || !issueIdPattern.test(id))) {
      throw new MeetingIssueError("Danh sách thông báo không hợp lệ.", 400);
    }
    return NextResponse.json(await readMeetingNotices(auth.uid, [...new Set<string>(ids)]), { headers });
  } catch (error) {
    return replyError(error);
  }
}

function replyError(error: unknown) {
  return NextResponse.json({ error: error instanceof MeetingIssueError ? error.message : "Không thể xử lý thông báo." }, {
    status: error instanceof MeetingIssueError ? error.status : 503, headers,
  });
}
