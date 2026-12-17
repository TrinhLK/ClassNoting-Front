import { NextResponse } from "next/server";
import { verifySystemAdmin } from "@/app/lib/admin-auth";
import { momoRecipient } from "@/app/lib/minute-account";
import { checkRateLimit } from "@/app/lib/rate-limit";
import { getMomoPaymentQr, saveMomoPaymentQr } from "@/app/lib/momo-payment-qr";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(req: Request) {
  const admin = await verifySystemAdmin(req);
  if (admin instanceof NextResponse) return admin;
  try {
    const recipient = momoRecipient();
    return NextResponse.json({ recipient, qrImage: recipient && await getMomoPaymentQr(recipient.phone) }, { headers });
  } catch {
    return NextResponse.json({ error: "Không tải được mã QR MoMo." }, { status: 503, headers });
  }
}

export async function PUT(req: Request) {
  const admin = await verifySystemAdmin(req);
  if (admin instanceof NextResponse) return admin;
  if (!checkRateLimit(`admin-momo-qr:${admin.uid}`, 5, 60_000).allowed) {
    return NextResponse.json({ error: "Vui lòng đợi trước khi thử lại." }, { status: 429, headers });
  }
  const recipient = momoRecipient();
  if (!recipient) return NextResponse.json({ error: "Chưa cấu hình ví nhận tiền MoMo." }, { status: 409, headers });
  try {
    if (!await saveMomoPaymentQr(req, recipient.phone, admin.uid)) {
      return NextResponse.json({ error: "Không đọc được VietQR nhận tiền. Hãy dùng ảnh PNG hoặc JPG gốc từ MoMo, tối đa 512 KB." }, { status: 400, headers });
    }
    return NextResponse.json({ ok: true }, { headers });
  } catch {
    return NextResponse.json({ error: "Không lưu được mã QR MoMo." }, { status: 503, headers });
  }
}
