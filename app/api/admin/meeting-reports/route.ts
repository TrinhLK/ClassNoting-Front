import { NextResponse } from "next/server";
import { verifySystemAdmin } from "@/app/lib/admin-auth";
import { issueIdPattern } from "@/app/lib/meeting-issues";
import { listMeetingReports, MeetingIssueError, readIssueBody, reviewMeetingIssue } from "@/app/lib/meeting-issues-server";
import { checkRateLimit } from "@/app/lib/rate-limit";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(req: Request) {
  const admin = await verifySystemAdmin(req);
  if (admin instanceof NextResponse) return admin;
  try {
    if (!checkRateLimit(`admin-meeting-report-list:${admin.uid}`, 60, 60_000).allowed) throw new MeetingIssueError("Vui lòng đợi trước khi tải lại.", 429);
    const cursor = new URL(req.url).searchParams.get("cursor");
    if (cursor !== null && !issueIdPattern.test(cursor)) throw new MeetingIssueError("Trang không hợp lệ.", 400);
    return NextResponse.json(await listMeetingReports(cursor), { headers });
  } catch (error) {
    return replyError(error);
  }
}

export async function PATCH(req: Request) {
  const admin = await verifySystemAdmin(req);
  if (admin instanceof NextResponse) return admin;
  try {
    if (!checkRateLimit(`admin-meeting-report-review:${admin.uid}`, 60, 60_000).allowed) throw new MeetingIssueError("Vui lòng chờ trước khi cập nhật tiếp.", 429);
    const { id } = await readIssueBody(req);
    if (typeof id !== "string" || !issueIdPattern.test(id)) throw new MeetingIssueError("Báo cáo không hợp lệ.", 400);
    return NextResponse.json({ reviewedAt: await reviewMeetingIssue(id) }, { headers });
  } catch (error) {
    return replyError(error);
  }
}

function replyError(error: unknown) {
  return NextResponse.json({ error: error instanceof MeetingIssueError ? error.message : "Không xử lý được báo cáo cuộc họp." }, {
    status: error instanceof MeetingIssueError ? error.status : 503, headers,
  });
}
