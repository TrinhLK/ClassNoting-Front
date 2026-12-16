import { NextResponse } from "next/server";
import { verifyExtensionAuth } from "@/app/lib/extension-auth";
import { getAdminDb } from "@/app/lib/firebase-admin";
import { readShareAttendance, shareAttendanceRef } from "@/app/lib/share-attendance";
import { MinuteAccountError, requirePremiumMinutes } from "@/app/lib/minute-account";

type Context = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Context) {
  const auth = await verifyExtensionAuth(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await ctx.params;
  try {
    if (!/^[\w-]{1,160}$/.test(id)) return NextResponse.json({ error: "Không tìm thấy cuộc họp." }, { status: 404 });
    const meeting = (await getAdminDb().collection("meetings").doc(id).get()).data();
    if (!meeting || meeting.userId !== auth.uid || meeting.isDeleted) {
      return NextResponse.json({ error: "Không tìm thấy cuộc họp." }, { status: 404 });
    }
    const includeAttendance = meeting.shareToken ? await readShareAttendance(id, meeting.shareToken) : undefined;
    return NextResponse.json({ includeAttendance: includeAttendance ?? !meeting.shareToken }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return NextResponse.json({ error: "Không thể tải tùy chọn chia sẻ." }, { status: 503 });
  }
}

export async function POST(req: Request, ctx: Context) {
  const auth = await verifyExtensionAuth(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await ctx.params;
  if (!/^[\w-]{1,160}$/.test(id)) return NextResponse.json({ error: "Không tìm thấy cuộc họp." }, { status: 404 });
  try {
    const { action, includeAttendance } = await req.json();
    if (action !== "export" && action !== "share") return NextResponse.json({ error: "Thao tác không hợp lệ." }, { status: 400 });
    if (includeAttendance !== undefined && (action !== "share" || typeof includeAttendance !== "boolean")) {
      return NextResponse.json({ error: "Tùy chọn chia sẻ không hợp lệ." }, { status: 400 });
    }
    await requirePremiumMinutes(auth.uid);
    const db = getAdminDb();
    const ref = db.collection("meetings").doc(id);
    const data = await db.runTransaction(async tx => {
      const meeting = (await tx.get(ref)).data();
      if (!meeting || meeting.userId !== auth.uid || meeting.isDeleted) return null;
      if (action === "export") return { ok: true };
      const token = meeting.shareToken || crypto.randomUUID();
      if (!meeting.shareToken) tx.update(ref, { shareToken: token });
      if (includeAttendance !== undefined) tx.set(shareAttendanceRef(id), { token, enabled: includeAttendance });
      return { ok: true, token };
    });
    return data ? NextResponse.json(data, { headers: { "Cache-Control": "no-store" } })
      : NextResponse.json({ error: "Không tìm thấy cuộc họp." }, { status: 404 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof MinuteAccountError ? error.message : "Không thể kiểm tra quyền sử dụng." },
      { status: error instanceof MinuteAccountError ? error.status : error instanceof SyntaxError ? 400 : 503 });
  }
}
