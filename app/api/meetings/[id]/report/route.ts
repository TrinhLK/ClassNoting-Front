import { NextResponse } from "next/server";
import { verifyExtensionAuth } from "@/app/lib/extension-auth";
import { isValidAiSessionId } from "@/app/lib/ai-session";
import { issueIdPattern, reportDescriptionLimit } from "@/app/lib/meeting-issues";
import { MeetingIssueError, readIssueBody, reportMeetingIssue } from "@/app/lib/meeting-issues-server";
import { checkRateLimit } from "@/app/lib/rate-limit";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await verifyExtensionAuth(req);
  if (auth instanceof NextResponse) return auth;
  const headers = { "Cache-Control": "private, no-store" };
  try {
    if (!checkRateLimit(`meeting-report:${auth.uid}`, 10, 60_000).allowed) throw new MeetingIssueError("Vui lòng đợi trước khi gửi thêm báo cáo.", 429);
    const { id } = await params;
    if (!isValidAiSessionId(id)) throw new MeetingIssueError("Cuộc họp không hợp lệ.", 400);
    const { description, errorId, reportId, draftTitle } = await readIssueBody(req);
    if (typeof description !== "string" || !description.trim() || description.length > reportDescriptionLimit
      || typeof reportId !== "string" || !issueIdPattern.test(reportId)
      || (draftTitle !== undefined && (typeof draftTitle !== "string" || draftTitle.length > 250))
      || (errorId !== undefined && (typeof errorId !== "string" || !issueIdPattern.test(errorId)))) {
      throw new MeetingIssueError("Hãy nhập mô tả lỗi hợp lệ, tối đa 2.000 ký tự.", 400);
    }
    return NextResponse.json({ id: await reportMeetingIssue(auth, id, description.trim(), reportId, errorId, draftTitle) }, { status: 201, headers });
  } catch (error) {
    return NextResponse.json({ error: error instanceof MeetingIssueError ? error.message : "Chưa gửi được báo lỗi. Vui lòng thử lại." }, {
      status: error instanceof MeetingIssueError ? error.status : 503, headers,
    });
  }
}
