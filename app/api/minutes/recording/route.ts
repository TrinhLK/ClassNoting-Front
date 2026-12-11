import { NextResponse } from "next/server";
import { verifyExtensionAuth } from "@/app/lib/extension-auth";
import { MinuteAccountError, updateRecordingAllowance } from "@/app/lib/minute-account";
import { checkRateLimit } from "@/app/lib/rate-limit";

export async function POST(req: Request) {
  const auth = await verifyExtensionAuth(req);
  if (auth instanceof NextResponse) return auth;
  if (!checkRateLimit(`minute-recording:${auth.uid}`, 60, 60_000).allowed) {
    return NextResponse.json({ error: "Vui lòng đợi trước khi thử lại." }, { status: 429 });
  }
  try {
    return NextResponse.json(await updateRecordingAllowance(auth.uid, await req.json()),
      { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const status = error instanceof MinuteAccountError ? error.status : error instanceof SyntaxError ? 400 : 503;
    return NextResponse.json(error instanceof MinuteAccountError
      ? { error: error.message, code: error.code }
      : { error: "Không thể xác nhận số phút ghi âm." }, { status });
  }
}
