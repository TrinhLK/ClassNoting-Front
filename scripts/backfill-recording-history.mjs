// Read-only dry run by default. --apply replaces only admin reporting snapshots.
// node --env-file=.env.local scripts/backfill-recording-history.mjs [--apply]
import { pathToFileURL } from "node:url";
import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";

// First production deployment that started debiting minutes.
const cutoffAt = Date.parse("2026-12-10T03:10:24.737Z");
const maxSeconds = 24 * 60 * 60;
const beforeCutoff = time => Number.isFinite(time) && time > 0 && time < cutoffAt;
const toMs = seconds => Number.isFinite(seconds) && seconds > 0 && seconds <= maxSeconds
  ? Math.round(seconds * 1_000)
  : 0;
const identity = (uid, id) => `${uid}:${id}`;

function audioObject(url) {
  try {
    const value = new URL(url);
    return value.protocol === "https:" ? value.origin + value.pathname : null;
  } catch {
    return null;
  }
}

export function collectRecordingHistory(meetings, liveSessions, extensionSessions) {
  const liveByMeeting = new Map(liveSessions.map(live => [identity(live.hostId, live.id), live]));
  const extensionByMeeting = new Map();
  for (const { id, ownerUid, meetingId } of extensionSessions) {
    for (const linkedId of [id, `ext_${id}`, meetingId]) {
      if (linkedId) extensionByMeeting.set(identity(ownerUid, linkedId), id);
    }
  }
  const extensionKey = (uid, id, linkedId) => {
    const canonical = extensionByMeeting.get(identity(uid, linkedId || id))
      ?? extensionByMeeting.get(identity(uid, id));
    return canonical ? `extension:${canonical}` : null;
  };
  const candidates = new Map();

  for (const row of meetings) {
    const { userId, id, source, duration, createdAt, audioUrl, status } = row;
    if (!userId || !beforeCutoff(createdAt) || row.isMinuteOnly || status === "draft"
      || source === "upload" || audioUrl === "/demo.mp3" || id.startsWith("live_")) continue;
    const live = liveByMeeting.get(identity(userId, id));
    if (live?.metered || (live && !beforeCutoff(live.startedAt))) continue;

    const extension = extensionKey(userId, id, row.extensionSessionId);
    const kind = extension ?? (row.botId ? `bot:${row.botId}` : null)
      ?? (live || source === "live" || id.startsWith("live-") ? `live:${id}` : null);
    if (!kind) continue;
    const time = toMs(duration);
    const candidateKey = identity(userId, kind);
    if (time > (candidates.get(candidateKey)?.recordedMs ?? 0)) {
      candidates.set(candidateKey, { uid: userId, recordedMs: time, audio: audioObject(audioUrl) });
    }
  }

  // Some ended live sessions never got a meeting document. Their last saved
  // transcript timestamp is the recoverable lower bound of recording time.
  for (const live of liveSessions) {
    if (!live.hostId || live.metered || live.status !== "ended" || !beforeCutoff(live.startedAt)) continue;
    const kind = extensionKey(live.hostId, live.id) ?? `live:${live.id}`;
    const key = identity(live.hostId, kind);
    if (candidates.has(key)) continue;
    const time = (live.segments || []).reduce((last, row) => Math.max(last, toMs(row.end)), 0);
    if (time) candidates.set(key, { uid: live.hostId, recordedMs: time, audio: null });
  }

  const totals = new Map();
  const seenAudio = new Set();
  for (const { uid, recordedMs, audio } of [...candidates.values()].sort((a, b) => b.recordedMs - a.recordedMs)) {
    const key = audio && identity(uid, audio);
    if (key && seenAudio.has(key)) continue;
    if (key) seenAudio.add(key);
    const prior = totals.get(uid) ?? { recordedMs: 0, recordings: 0 };
    totals.set(uid, { recordedMs: prior.recordedMs + recordedMs, recordings: prior.recordings + 1 });
  }
  return totals;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const app = initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY)) });
  const db = getFirestore(app);
  try {
    const [meetings, live, extension] = await Promise.all([
      db.collection("meetings").select("userId", "source", "duration", "createdAt", "audioUrl",
        "isMinuteOnly", "status", "extensionSessionId", "botId").get(),
      db.collection("live_sessions").select("hostId", "startedAt", "status", "metered").get(),
      db.collection("ext_sessions").select("ownerUid", "meetingId").get(),
    ]);
    const rows = (snapshot) => snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id }));
    const meetingRows = rows(meetings);
    const liveRows = rows(live);

    // Fetch transcript fields only for historical sessions that may need a fallback.
    const saved = new Set(meetingRows.filter(row => toMs(row.duration) > 0 && beforeCutoff(row.createdAt)
      && !row.isMinuteOnly && row.status !== "draft" && row.source !== "upload" && !row.id.startsWith("live_"))
      .map(row => identity(row.userId, row.id)));
    const fallback = liveRows.filter(row => !row.metered && row.status === "ended"
      && beforeCutoff(row.startedAt) && !saved.has(identity(row.hostId, row.id)));
    for (let index = 0; index < fallback.length; index += 100) {
      const group = fallback.slice(index, index + 100);
      const docs = await db.getAll(...group.map(row => db.collection("live_sessions").doc(row.id)), { fieldMask: ["segments"] });
      for (const [i, doc] of docs.entries()) group[i].segments = doc.data()?.segments;
    }
    const totals = collectRecordingHistory(meetingRows, liveRows, rows(extension));
    const collection = db.collection("server_recording_history");
    const writes = [];
    const auth = getAuth(app);
    let cursor;
    do {
      const page = await auth.listUsers(1000, cursor);
      for (const { uid } of page.users) if (totals.has(uid)) writes.push([collection.doc(uid), totals.get(uid)]);
      cursor = page.pageToken;
    } while (cursor);
    if (apply) {
      for (let i = 0; i < writes.length; i += 400) {
        const batch = db.batch();
        for (const [ref, total] of writes.slice(i, i + 400)) {
          batch.set(ref, { ...total, cutoffAt, calculatedAt: Date.now() });
        }
        await batch.commit();
      }
    }
    console.log(JSON.stringify({
      mode: apply ? "applied" : "dry-run",
      accounts: writes.length,
      recordings: writes.reduce((sum, [, value]) => sum + value.recordings, 0),
      recordedMs: writes.reduce((sum, [, value]) => sum + value.recordedMs, 0),
    }));
  } finally {
    await db.terminate();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
