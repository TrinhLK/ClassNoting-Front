import { NextResponse } from "next/server";
import { verifyExtensionAuth } from "@/app/lib/extension-auth";
import { getMinuteOrder, momoRecipient } from "@/app/lib/minute-account";
import { getMomoOrderQr } from "@/app/lib/momo-payment-qr";

export async function GET(req: Request) {
  const auth = await verifyExtensionAuth(req);
  if (auth instanceof NextResponse) return auth;
  const headers = { "Cache-Control": "private, no-store" };
  try {
    const recipient = momoRecipient();
    const order = recipient && await getMinuteOrder(auth.uid);
    const qr = recipient && order && !order.paidAt && !order.provider
      ? await getMomoOrderQr(recipient.phone, order.reference) : { qrImage: null, prefilled: false };
    return NextResponse.json(qr, { headers });
  } catch {
    return NextResponse.json({ error: "Không tải được mã QR MoMo." }, { status: 503, headers });
  }
}
