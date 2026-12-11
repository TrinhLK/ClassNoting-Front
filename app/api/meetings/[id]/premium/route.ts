import { NextResponse } from "next/server";
import { verifyExtensionAuth } from "@/app/lib/extension-auth";
import { getAdminDb } from "@/app/lib/firebase-admin";
import { MinuteAccountError, requirePremiumMinutes } from "@/app/lib/minute-account";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await verifyExtensionAuth(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await ctx.params;
  if (!/^[\w-]{1,160}$/.test(id)) return NextResponse.json({ error: "Không tìm thấy cuộc họp." }, { status: 404 });
  try {
    const { action } = await req.json();
    if (action !== "export" && action !== "share") return NextResponse.json({ error: "Thao tác không hợp lệ." }, { status: 400 });
    await requirePremiumMinutes(auth.uid);
    const db = getAdminDb();
    const ref = db.collection("meetings").doc(id);
    const data = await db.runTransaction(async tx => {
      const meeting = (await tx.get(ref)).data();
      if (!meeting || meeting.userId !== auth.uid || meeting.isDeleted) return null;
      if (action === "export") return { ok: true };
      const token = meeting.shareToken || crypto.randomUUID();
      if (!meeting.shareToken) tx.update(ref, { shareToken: token });
      return { ok: true, token };
    });
    return data ? NextResponse.json(data, { headers: { "Cache-Control": "no-store" } })
      : NextResponse.json({ error: "Không tìm thấy cuộc họp." }, { status: 404 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof MinuteAccountError ? error.message : "Không thể kiểm tra quyền sử dụng." },
      { status: error instanceof MinuteAccountError ? error.status : error instanceof SyntaxError ? 400 : 503 });
  }
}
