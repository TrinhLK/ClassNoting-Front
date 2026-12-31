import { NextResponse } from "next/server";
import { verifyExtensionAuth } from "@/app/lib/extension-auth";
import { createMinuteOrder, getMinuteBalance, getMinuteOrder, MinuteAccountError, momoRecipient } from "@/app/lib/minute-account";
import { getTokenUsage } from "@/app/lib/ai-token-usage";
import { MINUTE_PACK } from "@/app/lib/minute-plan";
import { checkRateLimit } from "@/app/lib/rate-limit";
import { momoGateway } from "@/app/lib/momo-gateway";
import { beginMomoCheckout } from "@/app/lib/momo-checkout";
import { SYSTEM_ADMIN_UID } from "@/app/lib/admin-identity";

export async function GET(req: Request) {
  const auth = await verifyExtensionAuth(req);
  if (auth instanceof NextResponse) return auth;
  try {
    const [balance, order, tokens] = await Promise.all([
      getMinuteBalance(auth.uid), getMinuteOrder(auth.uid),
      // Minutes gate recording and AI features, so they must load even when the token count cannot.
      getTokenUsage(auth.uid).catch(() => null),
    ]);
    const mode = momoGateway()?.mode;
    return NextResponse.json({ balance, order, tokens, recipient: momoRecipient(), pack: MINUTE_PACK,
      merchantCheckout: mode === "production", sandboxCheckout: mode === "sandbox" && auth.uid === SYSTEM_ADMIN_UID }, {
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
    const config = momoGateway();
    const order = config?.mode === "production"
      ? await beginMomoCheckout(config, auth.uid) : await createMinuteOrder(auth.uid);
    return NextResponse.json({ order }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof MinuteAccountError ? error.message : "Không thể tạo yêu cầu MoMo." },
      { status: error instanceof MinuteAccountError ? error.status : 503 });
  }
}
