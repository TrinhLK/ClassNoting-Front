import { getAdminDb } from "@/app/lib/firebase-admin";
import { getGoogleServiceToken } from "@/app/lib/google-service-token";
import { MEETING_STATUS } from "@/app/lib/constants";
import { botRetired } from "@/app/lib/bot-retired";
import {
  botResponse, workerAuthorized, PERSONAL_BOT_JOBS, PERSONAL_BOT_LEASE_MS,
} from "@/app/lib/personal-bots";

const activeStates = ["joining", "waiting", "recording", "saving"];
const uuid = /^[a-f0-9-]{36}$/;

export async function POST(request: Request) {
  if (!workerAuthorized(request)) return botResponse({ error: "Unauthorized" }, 401);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return botResponse({ error: "Invalid request" }, 400);
  if (body.action === "claim") return botResponse({ job: null });
  if (body.action === "profile") return botRetired();

  const db = getAdminDb();
  const jobs = db.collection(PERSONAL_BOT_JOBS);
  const now = Date.now();
  if (typeof body.id !== "string" || !uuid.test(body.id) || typeof body.lease !== "string") {
    return botResponse({ error: "Invalid job" }, 400);
  }
  const ref = jobs.doc(body.id);
  const lock = jobs.doc("_worker");
  const allowed = body.action === "heartbeat" ? activeStates : body.action === "finish" ? ["failed", "cancelled"] : [];
  if (!allowed.includes(body.state)) return botResponse({ error: "Invalid state" }, 400);
  const result = await db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data();
    const worker = (await tx.get(lock)).data();
    if (!current || current.lease !== body.lease || !activeStates.includes(current.state)
        || worker?.id !== body.id || worker?.lease !== body.lease || current.leaseUntil < now) return null;
    const leaseUntil = body.action === "finish" ? 0 : now + PERSONAL_BOT_LEASE_MS;
    const detail = typeof body.detail === "string" ? body.detail.slice(0, 200) : "";
    tx.update(ref, { state: body.state, leaseUntil, detail });
    tx.update(lock, { leaseUntil });
    return { cancel: current.cancelRequested === true };
  });
  return result ? botResponse(result) : botResponse({ error: "Job lease expired" }, 409);
}

export async function PUT(request: Request) {
  if (!workerAuthorized(request)) return botResponse({ error: "Unauthorized" }, 401);
  const url = new URL(request.url);
  const id = url.searchParams.get("id") ?? "";
  const lease = request.headers.get("X-Bot-Lease") ?? "";
  const duration = Number(url.searchParams.get("duration"));
  const size = Number(request.headers.get("Content-Length"));
  if (!uuid.test(id) || !uuid.test(lease) || !request.body || !Number.isFinite(duration)
      || duration < 2 || duration > 3 * 3600 + 60 || !Number.isSafeInteger(size) || size < 1000 || size > 36_000_000) {
    return botResponse({ error: "Invalid audio" }, 400);
  }
  const db = getAdminDb();
  const jobs = db.collection(PERSONAL_BOT_JOBS);
  const ref = jobs.doc(id);
  const job = (await ref.get()).data();
  if (job?.state === "complete" && job.lease === lease) return botResponse({ meetingId: job.meetingId });
  if (!job || job.state !== "saving" || job.lease !== lease || job.leaseUntil < Date.now()) {
    return botResponse({ error: "Job lease expired" }, 409);
  }

  const bucket = process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET;
  const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (!bucket || !serviceAccount) return botResponse({ error: "Storage unavailable" }, 503);
  const object = `users/${job.uid}/uploads/personal-${id}.ogg`;
  const { access_token } = await getGoogleServiceToken(JSON.parse(serviceAccount));
  const headers = { Authorization: `Bearer ${access_token}` };
  const session = await fetch(`https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(bucket)}/o?uploadType=resumable&ifGenerationMatch=0`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json", "X-Upload-Content-Type": "audio/ogg", "X-Upload-Content-Length": String(size) },
    body: JSON.stringify({ name: object, contentType: "audio/ogg", metadata: { firebaseStorageDownloadTokens: job.fileToken } }),
    signal: AbortSignal.timeout(10_000),
  });
  if (session.status !== 412) {
    const location = session.headers.get("Location");
    if (!session.ok || !location || new URL(location).origin !== "https://storage.googleapis.com") {
      return botResponse({ error: "Cannot prepare audio upload" }, 502);
    }
    const upload = await fetch(location, {
      method: "PUT", headers: { "Content-Type": "audio/ogg", "Content-Length": String(size) },
      body: request.body, duplex: "half", signal: AbortSignal.timeout(32_000),
    } as RequestInit);
    if (!upload.ok && upload.status !== 412) return botResponse({ error: "Cannot save audio" }, 502);
  }
  const meetingId = `personal-${id}`;
  const meeting = db.collection("meetings").doc(meetingId);
  const lock = jobs.doc("_worker");
  const saved = await db.runTransaction(async tx => {
    const data = (await tx.get(ref)).data();
    const worker = (await tx.get(lock)).data();
    if (data?.state === "complete" && data.lease === lease) return true;
    if (!data || data.state !== "saving" || data.lease !== lease || worker?.lease !== lease) return false;
    tx.set(meeting, {
      id: meetingId, userId: job.uid, title: job.title, createdAt: job.joinAt, duration,
      audioUrl: `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(object)}?alt=media&token=${job.fileToken}`,
      meetingUrl: job.meetingUrl, status: MEETING_STATUS.DRAFT, source: "bot", provider: "meet",
      language: "vi", isDeleted: false, segments: [], speakers: [], summary: "",
    });
    tx.update(ref, { state: "complete", meetingId, leaseUntil: 0, detail: "" });
    tx.update(lock, { leaseUntil: 0 });
    return true;
  });
  return saved ? botResponse({ meetingId }) : botResponse({ error: "Job lease expired" }, 409);
}
