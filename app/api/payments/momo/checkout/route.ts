import { NextResponse } from "next/server";
import { verifySystemAdmin } from "@/app/lib/admin-auth";
import { verifyExtensionAuth } from "@/app/lib/extension-auth";
import { MinuteAccountError } from "@/app/lib/minute-account";
import { beginMomoCheckout, refreshMomoCheckout } from "@/app/lib/momo-checkout";
import { momoGateway } from "@/app/lib/momo-gateway";
import { checkRateLimit } from "@/app/lib/rate-limit";

const headers = { "Cache-Control": "private, no-store" };

async function checkout(req: Request, refresh: boolean) {
  const config = momoGateway();
  if (!config) return NextResponse.json({ error: "Cổng MoMo chưa được cấu hình." }, { status: 503, headers });
  const auth = await (config.mode === "sandbox" ? verifySystemAdmin(req) : verifyExtensionAuth(req));
  if (auth instanceof NextResponse) return auth;
  if (!checkRateLimit(`momo-gateway:${auth.uid}`, 8, 60_000).allowed) {
    return NextResponse.json({ error: "Vui lòng đợi trước khi thử lại." }, { status: 429, headers });
  }
  try {
    const order = await (refresh ? refreshMomoCheckout(config, auth.uid) : beginMomoCheckout(config, auth.uid));
    return NextResponse.json({ order, sandbox: config.mode === "sandbox" }, { headers });
  } catch (error) {
    return NextResponse.json({ error: error instanceof MinuteAccountError ? error.message : "Chưa kiểm tra được thanh toán MoMo. Vui lòng thử lại." },
      { status: error instanceof MinuteAccountError ? error.status : 503, headers });
  }
}

export const POST = (req: Request) => checkout(req, false);
export const PATCH = (req: Request) => checkout(req, true);
