import { NextResponse } from "next/server";
import { verifyExtensionAuth } from "@/app/lib/extension-auth";
import { createMinuteOrder, getMinuteBalance, getMinuteOrder, MinuteAccountError, momoRecipient } from "@/app/lib/minute-account";
import { MINUTE_PACK } from "@/app/lib/minute-plan";
import { checkRateLimit } from "@/app/lib/rate-limit";

export async function GET(req: Request) {
  const auth = await verifyExtensionAuth(req);
  if (auth instanceof NextResponse) return auth;
  try {
    const [balance, order] = await Promise.all([getMinuteBalance(auth.uid), getMinuteOrder(auth.uid)]);
    return NextResponse.json({ balance, order, recipient: momoRecipient(), pack: MINUTE_PACK }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return NextResponse.json({ error: "Không thể tải số phút sử dụng." }, { status: 503 });
  }
}

export async function POST(req: Request) {
  const auth = await verifyExtensionAuth(req);
  if (auth instanceof NextResponse) return auth;
  if (!checkRateLimit(`minute-order:${auth.uid}`, 5, 60_000).allowed) {
    return NextResponse.json({ error: "Vui lòng đợi trước khi thử lại." }, { status: 429 });
  }
  try {
    return NextResponse.json({ order: await createMinuteOrder(auth.uid) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof MinuteAccountError ? error.message : "Không thể tạo yêu cầu MoMo." },
      { status: error instanceof MinuteAccountError ? error.status : 503 });
  }
}
