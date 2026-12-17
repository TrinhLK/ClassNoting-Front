import { getAdminDb } from "@/app/lib/firebase-admin";
import { verifyExtensionAuth } from "@/app/lib/extension-auth";
import { checkRateLimit } from "@/app/lib/rate-limit";
import {
  botResponse, canonicalMeetUrl, personalBotEnabled, personalBotProfileId,
  PERSONAL_BOT_JOBS, PERSONAL_BOT_PROFILES, PERSONAL_BOT_TERMINAL,
} from "@/app/lib/personal-bots";

export async function GET(request: Request) {
  const auth = await verifyExtensionAuth(request);
  if (auth instanceof Response) return auth;
  if (!personalBotEnabled(auth.uid)) return botResponse({ enabled: false });
  const db = getAdminDb();
  const profileId = personalBotProfileId(auth.uid);
  const [profile, jobs] = await Promise.all([
    db.collection(PERSONAL_BOT_PROFILES).doc(profileId).get(),
    db.collection(PERSONAL_BOT_JOBS).where("uid", "==", auth.uid).get(),
  ]);
  return botResponse({
    enabled: true,
    profileId,
    linkedEmail: profile.data()?.email ?? null,
    jobs: jobs.docs.map(doc => {
      const { title, joinAt, stopAt, state, cancelRequested, detail, meetingId } = doc.data();
      return { id: doc.id, title, joinAt, stopAt, state, cancelRequested: cancelRequested === true, detail, meetingId };
    }).sort((a, b) => b.joinAt - a.joinAt).slice(0, 30),
  });
}

export async function POST(request: Request) {
  const auth = await verifyExtensionAuth(request);
  if (auth instanceof Response) return auth;
  if (!personalBotEnabled(auth.uid)) return botResponse({ error: "Bot cá nhân chưa được bật cho tài khoản này." }, 403);
  if (!checkRateLimit(`personal-bot:${auth.uid}`, 20, 60_000).allowed) return botResponse({ error: "Thử lại sau." }, 429);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return botResponse({ error: "Yêu cầu không hợp lệ." }, 400);
  const db = getAdminDb();
  const queue = db.collection(PERSONAL_BOT_JOBS);
  if (body.action === "cancel" && typeof body.id === "string" && /^[a-f0-9-]{36}$/.test(body.id)) {
    const ref = queue.doc(body.id);
    const found = await db.runTransaction(async tx => {
      const job = (await tx.get(ref)).data();
      if (!job || job.uid !== auth.uid) return false;
      if (!PERSONAL_BOT_TERMINAL.includes(job.state)) {
        tx.update(ref, job.state === "scheduled" ? { state: "cancelled" } : { cancelRequested: true });
      }
      return true;
    });
    return found ? botResponse({ ok: true }) : botResponse({ error: "Không tìm thấy lịch ghi." }, 404);
  }
  if (body.action !== "schedule") return botResponse({ error: "Yêu cầu không hợp lệ." }, 400);
  const meetingUrl = canonicalMeetUrl(body.meetingUrl);
  const { joinAt, stopAt } = body;
  const title = typeof body.title === "string" ? body.title.trim().slice(0, 150) : "";
  const now = Date.now();
  if (!meetingUrl || !title || !Number.isSafeInteger(joinAt) || !Number.isSafeInteger(stopAt)
      || joinAt < now + 15_000 || joinAt > now + 90 * 86_400_000
      || stopAt < joinAt + 60_000 || stopAt > joinAt + 3 * 3_600_000) {
    return botResponse({ error: "Cần link Meet, tên cuộc họp và lịch hợp lệ. Thời lượng từ 1 phút đến 3 giờ." }, 400);
  }
  const profileId = personalBotProfileId(auth.uid);
  const profile = db.collection(PERSONAL_BOT_PROFILES).doc(profileId);
  const ref = queue.doc(crypto.randomUUID());
  const result = await db.runTransaction(async tx => {
    // Updating the same profile serializes concurrent requests from this account.
    const account = (await tx.get(profile)).data();
    if (!account?.email || account.uid !== auth.uid) return "unlinked";
    const ids = Array.isArray(account.pendingIds) ? account.pendingIds as string[] : [];
    const recent = await Promise.all(ids.map(id => tx.get(queue.doc(id))));
    const pending = recent.filter(doc => doc.exists && !PERSONAL_BOT_TERMINAL.includes(doc.data()!.state));
    if (pending.length >= 20 || pending.some(doc => joinAt < doc.data()!.stopAt && stopAt > doc.data()!.joinAt)) return "overlap";
    tx.set(ref, { uid: auth.uid, profileId, meetingUrl, title, joinAt, stopAt, state: "scheduled", createdAt: now });
    tx.update(profile, { pendingIds: [...pending.map(doc => doc.id), ref.id] });
    return "scheduled";
  });
  if (result === "unlinked") return botResponse({ error: "Cần liên kết tài khoản Google trước khi đặt lịch." }, 409);
  if (result === "overlap") return botResponse({ error: "Lịch bị trùng hoặc đã có 20 lịch chờ." }, 409);
  return botResponse({ id: ref.id }, 201);
}
