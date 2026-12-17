import { NextResponse } from "next/server";
import { verifySystemAdmin } from "@/app/lib/admin-auth";
import { approveMinuteOrders, listMinuteOrders } from "@/app/lib/admin-minute-orders";
import { MinuteAccountError } from "@/app/lib/minute-account";
import { MOMO_TRANSACTION_ID } from "@/app/lib/minute-plan";
import { checkRateLimit } from "@/app/lib/rate-limit";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(req: Request) {
  const admin = await verifySystemAdmin(req);
  if (admin instanceof NextResponse) return admin;
  if (!checkRateLimit(`admin-order-list:${admin.uid}`, 30, 60_000).allowed) {
    return NextResponse.json({ error: "Vui lòng đợi trước khi tải lại." }, { status: 429, headers });
  }
  const params = new URL(req.url).searchParams;
  const view = params.get("view");
  const cursor = params.get("cursor") || undefined;
  if ((view && view !== "approved") || (cursor && (view !== "approved" || !MOMO_TRANSACTION_ID.test(cursor)))) {
    return NextResponse.json({ error: "Bộ lọc không hợp lệ." }, { status: 400, headers });
  }
  try {
    return NextResponse.json(await listMinuteOrders(view === "approved", cursor), { headers });
  } catch (error) {
    return orderError(error, "Không tải được đơn mua phút.");
  }
}

export async function POST(req: Request) {
  const admin = await verifySystemAdmin(req);
  if (admin instanceof NextResponse) return admin;
  if (!checkRateLimit(`admin-order-review:${admin.uid}`, 60, 60_000).allowed) {
    return NextResponse.json({ error: "Vui lòng đợi trước khi duyệt thêm đơn." }, { status: 429, headers });
  }
  try {
    return NextResponse.json({ results: await approveMinuteOrders(admin.uid, await req.json()) }, { headers });
  } catch (error) {
    return orderError(error, "Không xử lý được nhóm đơn.");
  }
}

function orderError(error: unknown, message: string) {
  return NextResponse.json({ error: error instanceof MinuteAccountError ? error.message : message }, {
    status: error instanceof MinuteAccountError ? error.status : error instanceof SyntaxError ? 400 : 503,
    headers,
  });
}
