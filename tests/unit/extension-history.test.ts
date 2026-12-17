import { describe, it, expect, vi, beforeEach } from "vitest";
import { memoryFirestore } from "@/tests/helpers/admin-firestore";
const store = new Map<string, any>();
const db = memoryFirestore(store);
vi.mock("@/app/lib/firebase-admin", () => ({ getAdminDb: () => db }));
vi.mock("@/app/lib/extension-auth", () => ({ verifyExtensionAuth: async () => ({ uid: "u" }) }));
vi.mock("@/app/lib/minute-account", () => ({ getMinuteBalance: async () => ({ canUsePremium: true }), requirePremiumMinutes: async () => undefined }));
import { createExtSession, patchExtSession, loadExtHistory, getExtSession } from "@/app/lib/ext-sessions";
import { saveMeetingContent, loadMeetingContent } from "@/app/lib/meeting-content";
import { mockMeeting, mockSegment } from "@/tests/helpers/fixtures";
import { GET as readMeetingContent } from "@/app/api/meetings/[id]/content/route";
import { POST as updateShare } from "@/app/api/meetings/[id]/premium/route";
import { GET as readShare } from "@/app/api/share/[token]/route";
import { finalizeExtSession } from "@/app/lib/ext-finalize";
beforeEach(() => store.clear());

it("saves a 56-minute web recording into the existing Meet report with 42 participants and all chat", async () => {
  const session = await createExtSession({ ownerUid: "u", provider: "meet", meetingUrl: "x", title: "Họp Meet" });
  const participants = Array.from({ length: 42 }, (_, i) => ({ id: `p${i}`, name: `Người ${i + 1} ${"x".repeat(100)}` }));
  const observations = Array.from({ length: 180 }, (_, i) => ({
    id: `a${i}`, at: session.startedAt + i * 5000, complete: true, participants,
  }));
  const chatMessages = [{ id: "chat1", sender: "An", text: "Bình luận", timestamp: session.startedAt }];
  await patchExtSession(session.id, { chatMessages, attendanceObservations: observations });
  const initial = await finalizeExtSession((await getExtSession(session.id))!, "u");
  expect(initial.meetingId).toBe(`ext_${session.id}`);
  const metaRef = `meetings/${initial.meetingId}`;
  expect(store.get(metaRef)).toMatchObject({ contentPaged: true, duration: 0 });
  const recording = {
    title: "Cuộc họp trực tiếp 16/12/2026", createdAt: session.startedAt + 2000, duration: 3410,
    audioUrl: "https://storage.googleapis.com/bucket/users/u/uploads/meeting.webm",
    segments: [mockSegment({ id: "web-1", text: "Nội dung ghi âm" })], speakers: [], summary: "Tóm tắt đã tạo",
  };
  const ended = (await getExtSession(session.id))!;
  await Promise.all([finalizeExtSession(ended, "u", recording), finalizeExtSession(ended, "u")]);
  const saved = await loadMeetingContent(store.get(metaRef));
  expect(saved).toMatchObject({ ...recording, participants, chatMessages, contentPaged: true, status: "completed" });
  expect(saved.attendanceObservations).toHaveLength(180);
  expect([...store.keys()].filter(key => /^meetings\/[^/]+$/.test(key))).toEqual([metaRef]);
});

describe("durable meeting history", () => {
  it("keeps all chat after the live preview cap and deduplicates retries", async () => {
    const session = await createExtSession({ ownerUid: "u", provider: "meet", meetingUrl: "https://meet.google.com/abc-defg-hij", title: "test" });
    for (let batch = 0; batch < 7; batch++) {
      const patch = { chatMessages: Array.from({ length: 100 }, (_, i) => ({ id: `c${batch * 100 + i}`, sender: "An", text: "hello", timestamp: batch * 100 + i })) };
      await patchExtSession(session.id, patch); await patchExtSession(session.id, patch);
    }
    const preview = (await getExtSession(session.id))!;
    expect(preview.chatMessages.length).toBeLessThanOrEqual(500);
    expect((await loadExtHistory(preview)).chatMessages).toHaveLength(700);
  });
  it("ignores stale speaker revisions and retains both concurrent batches", async () => {
    const s = await createExtSession({ ownerUid: "u", provider: "meet", meetingUrl: "x", title: "test" });
    const seg = { id: "s", speaker: "An", start: 0, end: 1, text: "Hi", revision: 2 };
    await Promise.all([patchExtSession(s.id, { liveSegments: [seg] }), patchExtSession(s.id, { chatMessages: [{ id: "c", sender: "B", text: "Yo", timestamp: 1 }] })]);
    await patchExtSession(s.id, { liveSegments: [{ ...seg, speaker: "Wrong", revision: 1 }] });
    const full = await loadExtHistory((await getExtSession(s.id))!);
    expect(full.liveSegments[0].speaker).toBe("An"); expect(full.chatMessages).toHaveLength(1);
  });
  it("pages large finalized meetings without losing rows", async () => {
    const meeting = mockMeeting({ segments: Array.from({ length: 550 }, (_, i) => mockSegment({ id: `s${i}`, text: "x".repeat(1500) })) });
    await saveMeetingContent(meeting);
    const stored = store.get(`meetings/${meeting.id}`);
    expect(stored.contentPaged).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(stored))).toBeLessThan(700000);
    expect((await loadMeetingContent(stored)).segments).toHaveLength(550);
  });
});

it("recovers the owner's 42-person roster and chat on an already saved extension recording", async () => {
  const session = await createExtSession({ ownerUid: "u", provider: "meet", meetingUrl: "x", title: "Meet" });
  const participants = Array.from({ length: 42 }, (_, i) => ({ id: `p${i}`, name: `Người ${i + 1}` }));
  const chatMessage = { id: "c1", sender: "An", text: "Bình luận đã ghi", timestamp: 10 };
  await patchExtSession(session.id, {
    chatMessages: [chatMessage],
    attendanceObservations: [{ id: "a1", at: 5, complete: true, participants }],
  });
  const meeting = mockMeeting({ id: `ext_${session.id}`, userId: "u", source: "extension", shareToken: "share" });
  await saveMeetingContent(meeting);
  const context = { params: Promise.resolve({ id: meeting.id }) };
  const owner = await readMeetingContent(new Request("https://noting.io.vn/content"), context);
  expect(owner.status).toBe(200);
  expect(await owner.json()).toMatchObject({
    participants, chatMessages: [chatMessage], attendanceObservations: [{ id: "a1" }],
    chatStats: { totalMessages: 1 },
  });
  const shared = await readMeetingContent(new Request("https://noting.io.vn/content?shareToken=share"), context);
  const publicContent = await shared.json();
  expect(publicContent).not.toHaveProperty("attendanceObservations");
  expect(publicContent).not.toHaveProperty("participants");
  await saveMeetingContent({ ...meeting, id: "unrelated", extensionSessionId: session.id, userId: "other" });
  const foreign = await readMeetingContent(new Request("https://noting.io.vn/content"), { params: Promise.resolve({ id: "unrelated" }) });
  expect(foreign.status).toBe(403);
  const linkedToForeignSession = mockMeeting({ id: "wrong-link", userId: "u",
    extensionSessionId: (await createExtSession({ ownerUid: "other", provider: "meet", meetingUrl: "x", title: "Private" })).id });
  await patchExtSession(linkedToForeignSession.extensionSessionId!, { chatMessages: [chatMessage] });
  await saveMeetingContent(linkedToForeignSession);
  const wrong = await readMeetingContent(new Request("https://noting.io.vn/content"), {
    params: Promise.resolve({ id: linkedToForeignSession.id }),
  });
  expect(await wrong.json()).not.toHaveProperty("chatMessages");
});

it("persists all attendance snapshots through retries, preview bounds and meeting pages", async () => {
  const session = await createExtSession({ownerUid:"u",provider:"meet",meetingUrl:"x",title:"presence"});
  const observations=Array.from({length:120},(_,i)=>({id:`o${i}`,at:i*5000,complete:true,participants:[{id:"a",name:"An"}]}));
  await patchExtSession(session.id,{attendanceObservations:observations});
  await patchExtSession(session.id,{attendanceObservations:observations.slice(0, 30).reverse()});
  const preview=(await getExtSession(session.id))!;
  expect(preview.attendanceObservations).toEqual([observations.at(-1)]);
  const full=await loadExtHistory(preview);
  expect(full.attendanceObservations).toHaveLength(120);
  expect(full.participants).toEqual([{id:"a",name:"An"}]);
  await saveMeetingContent(mockMeeting({contentPaged:true,attendanceObservations:full.attendanceObservations,participants:full.participants}));
  const restored=await loadMeetingContent(store.get("meetings/meeting_test_1"));
  expect(restored.attendanceObservations).toEqual(full.attendanceObservations);
  expect(restored.participants).toEqual(full.participants);
});

it("opens an owner's long recording from the stored preview and reads only the requested transcript pages", async () => {
  const segments = Array.from({ length: 210 }, (_, index) =>
    mockSegment({ id: `s${index}`, start: index * 10, end: index * 10 + 4, text: `Đoạn ${index}` }));
  const meeting = mockMeeting({ id: "owner-paged", userId: "u", contentPaged: true, duration: 2100, segments,
    participants: [{ name: "An" }], chatMessages: [{ id: "c1", text: "Bình luận", sender: "An", timestamp: 1 }] });
  await saveMeetingContent(meeting);
  const reads = vi.spyOn(db, "getAll");
  const read = (query: string, id = meeting.id) => readMeetingContent(
    new Request(`https://noting.io.vn/content?${query}`), { params: Promise.resolve({ id }) });
  try {
    const initial = await (await read("view=initial")).json();
    expect(initial.playback).toMatchObject({ firstPagePreview: true, pageCount: 4 });
    expect(initial.segments.map((segment: { id: string }) => segment.id)).toEqual(segments.slice(0, 6).map(segment => segment.id));
    expect(initial).not.toHaveProperty("chatMessages");
    expect(initial).not.toHaveProperty("participants");
    expect(reads).not.toHaveBeenCalled();

    expect((await (await read("view=transcript&page=0")).json()).segments).toEqual(segments.slice(0, 60));
    expect(reads).toHaveBeenCalledTimes(1);
    expect(reads.mock.calls[0]).toHaveLength(2);
    expect((await (await read("view=transcript&page=2")).json()).segments).toEqual(segments.slice(120, 180));
    expect(await (await read("view=chat")).json()).toMatchObject({ chatMessages: meeting.chatMessages });
    expect(await (await read("view=participants")).json()).toMatchObject({ sharedAttendance: [{ name: "An", commentCount: 1 }] });
    expect((await (await read("")).json()).segments).toEqual(segments);
    expect((await read("view=transcript&page=4")).status).toBe(400);

    await saveMeetingContent({ ...meeting, id: "private", userId: "other", shareToken: "public" });
    expect((await read("view=initial&shareToken=public", "private")).status).toBe(403);
    delete store.get(`meetings/${meeting.id}`).sharePreview;
    const legacy = await (await read("view=initial")).json();
    expect(legacy.playback.firstPagePreview).toBe(false);
    expect(legacy.segments).toEqual(segments.slice(0, 60));
  } finally {
    reads.mockRestore();
  }
});

it("enables and disables attendance on the existing link without replacing the meeting", async () => {
  const meeting = mockMeeting({ id: "m1", userId: "u", shareToken: "existing-link", participants: [{ id: "p1", name: "An" }] });
  await saveMeetingContent(meeting);
  const ctx = { params: Promise.resolve({ id: meeting.id }) };
  const link = () => readShare(new Request("https://noting.io.vn/api/share/existing-link"),
    { params: Promise.resolve({ token: "existing-link" }) });
  const toggle = (includeAttendance: boolean) => updateShare(new Request("https://noting.io.vn/premium", {
    method: "POST", body: JSON.stringify({ action: "share", includeAttendance }),
  }), ctx);
  expect(await (await link()).json()).not.toHaveProperty("sharedAttendance");
  expect(await (await toggle(true)).json()).toMatchObject({ token: "existing-link" });
  expect(await (await link()).json()).toMatchObject({ sharedAttendance: [{ name: "An", commentCount: 0, speakingSeconds: null }] });

  // Meeting edits must not accidentally change a link's data scope.
  await saveMeetingContent({ ...meeting, title: "Đã đổi tên" });
  expect(await (await link()).json()).toHaveProperty("sharedAttendance");
  expect(await (await toggle(false)).json()).toMatchObject({ token: "existing-link" });
  expect(await (await link()).json()).not.toHaveProperty("sharedAttendance");
});

it("serves the first ten minutes independently of chat and attendance, then loads the requested transcript window", async () => {
  const segments = [
    mockSegment({ id: "opening", start: 5, end: 10 }),
    mockSegment({ id: "boundary", start: 598, end: 601 }),
    mockSegment({ id: "ten", start: 600, end: 610 }),
    mockSegment({ id: "later", start: 1100, end: 1105 }),
    mockSegment({ id: "end", start: 1300, end: 1305 }),
  ];
  const chatMessage = { id: "late-chat", sender: "An", text: "Bình luận", timestamp: 1700000000000 };
  const meeting = mockMeeting({ id: "paged-share", userId: "u", shareToken: "window-token",
    contentPaged: true, duration: 1310, segments, participants: [{ id: "p1", name: "An" }], chatMessages: [chatMessage] });
  await saveMeetingContent(meeting);
  store.set("meetings/paged-share/share_settings/attendance", { token: "window-token", enabled: true });
  const read = (query: string) => readShare(new Request(`https://noting.io.vn/api/share/window-token?${query}`),
    { params: Promise.resolve({ token: "window-token" }) });

  const first = await (await read("view=initial")).json();
  expect(first.segments.map((segment: { id: string }) => segment.id)).toEqual(["opening", "boundary"]);
  expect(first.sharedPlayback).toEqual({ pageCount: 3, participantCount: 1, chatCount: 1 });
  expect(first).not.toHaveProperty("sharedAttendance");
  expect(first).not.toHaveProperty("chatMessages");

  const page = await (await read("view=transcript&page=1")).json();
  expect(page.segments.map((segment: { id: string }) => segment.id)).toEqual(["boundary", "ten", "later"]);
  expect((await read("view=transcript&page=3")).status).toBe(400);
  expect(await (await read("view=chat")).json()).toEqual({ chatMessages: [chatMessage] });
  expect(await (await read("view=participants")).json()).toMatchObject({ sharedAttendance: [{ name: "An", commentCount: 1 }] });

  // The old Firestore format still serves the same window when no index is present.
  const legacy = store.get("meetings/paged-share");
  delete legacy.contentIndex;
  expect(await (await read("view=transcript&page=1")).json()).toEqual(page);
});
