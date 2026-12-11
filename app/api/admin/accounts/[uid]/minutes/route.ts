import { NextResponse } from "next/server";
import { verifySystemAdmin } from "@/app/lib/admin-auth";
import { getAdminAuth } from "@/app/lib/firebase-admin";
import { adjustMinuteAccount, MinuteAccountError } from "@/app/lib/minute-account";
import { checkRateLimit } from "@/app/lib/rate-limit";

export async function PATCH(req: Request, ctx: { params: Promise<{ uid: string }> }) {
  const admin = await verifySystemAdmin(req);
  if (admin instanceof NextResponse) return admin;
  if (!checkRateLimit(`admin-minutes:${admin.uid}`, 30, 60_000).allowed) {
    return NextResponse.json({ error: "Vui lòng đợi trước khi thay đổi tiếp." }, { status: 429 });
  }
  const { uid } = await ctx.params;
  if (!/^[\w-]{1,128}$/.test(uid)) return NextResponse.json({ error: "Tài khoản không hợp lệ." }, { status: 400 });
  try {
    const target = await getAdminAuth().getUser(uid);
    if (target.disabled) return NextResponse.json({ error: "Tài khoản đang bị vô hiệu hóa." }, { status: 409 });
    return NextResponse.json({ uid, minutes: await adjustMinuteAccount(admin.uid, uid, await req.json()) }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    const status = error instanceof MinuteAccountError ? error.status : error instanceof SyntaxError ? 400
      : (error as { code?: string })?.code === "auth/user-not-found" ? 404 : 503;
    return NextResponse.json({ error: error instanceof MinuteAccountError ? error.message : "Không cập nhật được số phút." }, { status });
  }
}
