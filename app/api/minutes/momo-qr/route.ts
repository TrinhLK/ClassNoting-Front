import { NextResponse } from "next/server";
import { verifyExtensionAuth } from "@/app/lib/extension-auth";
import { getMinuteOrder, momoRecipient } from "@/app/lib/minute-account";
import { getMomoPaymentQr } from "@/app/lib/momo-payment-qr";

export async function GET(req: Request) {
  const auth = await verifyExtensionAuth(req);
  if (auth instanceof NextResponse) return auth;
  const headers = { "Cache-Control": "private, no-store" };
  try {
    const recipient = momoRecipient();
    const order = recipient && await getMinuteOrder(auth.uid);
    const qrImage = recipient && order && !order.paidAt ? await getMomoPaymentQr(recipient.phone) : null;
    return NextResponse.json({ qrImage }, { headers });
  } catch {
    return NextResponse.json({ error: "Không tải được mã QR MoMo." }, { status: 503, headers });
  }
}
