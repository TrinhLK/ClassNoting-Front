import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

export const PERSONAL_BOT_JOBS = "personal_bot_jobs";
export const PERSONAL_BOT_PROFILES = "personal_bot_profiles";
export const PERSONAL_BOT_LEASE_MS = 45_000;
export const PERSONAL_BOT_TERMINAL = ["complete", "cancelled", "failed"];

export function personalBotEnabled(uid: string) {
  return Boolean(process.env.PERSONAL_BOT_WORKER_SECRET)
    && (process.env.PERSONAL_BOT_PILOT_UIDS ?? "").split(",").map(id => id.trim()).includes(uid);
}

export function personalBotProfileId(uid: string) {
  return createHash("sha256").update(uid).digest("hex");
}

export function workerAuthorized(request: Request) {
  const secret = process.env.PERSONAL_BOT_WORKER_SECRET;
  if (!secret) return false;
  const actual = createHash("sha256").update(request.headers.get("Authorization") ?? "").digest();
  const expected = createHash("sha256").update(`Bearer ${secret}`).digest();
  return timingSafeEqual(actual, expected);
}

export function canonicalMeetUrl(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 500) return null;
  try {
    const url = new URL(input.trim());
    const code = url.pathname.match(/^\/([a-z]{3}-[a-z]{4}-[a-z]{3})\/?$/i)?.[1];
    return url.origin === "https://meet.google.com" && !url.username && !url.password && code
      ? `https://meet.google.com/${code.toLowerCase()}` : null;
  } catch {
    return null;
  }
}

export function botResponse(value: unknown, status = 200) {
  return NextResponse.json(value, { status, headers: { "Cache-Control": "no-store" } });
}
