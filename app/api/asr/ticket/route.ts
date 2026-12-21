import { NextResponse } from "next/server";
import { verifyExtensionAuth } from "@/app/lib/extension-auth";
import { checkRateLimit } from "@/app/lib/rate-limit";
import { issueAsrTicket } from "@/app/lib/asr-ticket";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

// Cấp vé 60 giây, dùng một lần, để trình duyệt mở WebSocket tới ASR realtime.
export async function POST(req: Request) {
  const user = await verifyExtensionAuth(req);
  if (user instanceof NextResponse) return user;
  if (!checkRateLimit(`asr:ticket:${user.uid}`, 30, 60_000).allowed) {
    return json({ error: "Too many requests" }, 429);
  }
  const secret = process.env.ASR_TICKET_SECRET;
  if (!secret) {
    console.error("[asr-ticket] ASR_TICKET_SECRET is not configured");
    return json({ error: "ASR ticket service is not configured" }, 503);
  }
  return json(await issueAsrTicket(user.uid, secret));
}
