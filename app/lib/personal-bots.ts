import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

export const PERSONAL_BOT_JOBS = "personal_bot_jobs";
export const PERSONAL_BOT_LEASE_MS = 45_000;

export function workerAuthorized(request: Request) {
  const secret = process.env.PERSONAL_BOT_WORKER_SECRET;
  if (!secret) return false;
  const actual = createHash("sha256").update(request.headers.get("Authorization") ?? "").digest();
  const expected = createHash("sha256").update(`Bearer ${secret}`).digest();
  return timingSafeEqual(actual, expected);
}

export function botResponse(value: unknown, status = 200) {
  return NextResponse.json(value, { status, headers: { "Cache-Control": "no-store" } });
}
