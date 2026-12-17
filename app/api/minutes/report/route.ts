import { NextResponse } from "next/server";
import { verifyExtensionAuth } from "@/app/lib/extension-auth";
import { MinuteAccountError, reportMinutePayment } from "@/app/lib/minute-account";
import { checkRateLimit } from "@/app/lib/rate-limit";

export async function POST(req: Request) {
  const auth = await verifyExtensionAuth(req);
  if (auth instanceof NextResponse) return auth;
  if (!checkRateLimit(`minute-order-report:${auth.uid}`, 10, 60_000).allowed) {
    return NextResponse.json({ error: "Vui lòng đợi trước khi thử lại." }, { status: 429 });
  }
  try {
    return NextResponse.json({ order: await reportMinutePayment(auth.uid, await req.json()) }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    const message = error instanceof MinuteAccountError ? error.message : "Không gửi được thông báo thanh toán.";
    const status = error instanceof MinuteAccountError ? error.status : error instanceof SyntaxError ? 400 : 503;
    return NextResponse.json({ error: message }, { status });
  }
}
