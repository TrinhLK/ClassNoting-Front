import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ subscribe: vi.fn(), drafts: vi.fn(), stop: vi.fn(), get: vi.fn(), remove: vi.fn(), schedule: vi.fn(), callback: undefined as any, error: undefined as any }));
vi.mock("firebase/firestore", () => ({ collection: vi.fn(), doc: vi.fn((_db, _collection, id) => id), getDocFromServer: m.get, where: vi.fn(), query: vi.fn(), onSnapshot: (...args: any[]) => m.subscribe(...args) }));
vi.mock("@/app/lib/firebase", () => ({ db: {} }));
vi.mock("@/app/lib/indexedDB", () => ({ getAllDraftsMeta: m.drafts, deleteDraft: m.remove, scheduleDraftCleanup: m.schedule }));
import { useDashboardMeetings } from "@/app/hooks/useDashboardMeetings";
import { DRAFT_RETENTION_MS } from "@/app/lib/draft-retention";
import { mockMeeting, mockSegment } from "@/tests/helpers/fixtures";
const snapshot = (id: string) => ({ docs: [{ id, data: () => mockMeeting({ id }) }] });
beforeEach(() => {
  vi.clearAllMocks();
  m.subscribe.mockImplementation((_query, callback, error) => { m.callback = callback; m.error = error; return m.stop; });
  m.drafts.mockResolvedValue([]);
  m.get.mockResolvedValue({ exists: () => false });
  m.remove.mockResolvedValue(true);
});
it("shows realtime data without waiting for local drafts or another cloud fetch", async () => {
  m.drafts.mockReturnValue(new Promise(() => {}));
  const { result } = renderHook(() => useDashboardMeetings("u1", 0, vi.fn()));
  act(() => m.callback(snapshot("m1")));
  expect(result.current.loading).toBe(false);
  expect(result.current.meetings[0].id).toBe("m1");
});
it("does not resubscribe when notification callbacks or refresh signal change", async () => {
  const { result, rerender } = renderHook(({ signal }) => useDashboardMeetings("u1", signal, vi.fn()), { initialProps: { signal: 0 } });
  act(() => m.callback(snapshot("m1")));
  rerender({ signal: 1 });
  act(() => result.current.refresh());
  await waitFor(() => expect(m.drafts).toHaveBeenCalled());
  expect(m.subscribe).toHaveBeenCalledTimes(1);
  expect(result.current.loading).toBe(false);
  expect(result.current.meetings[0].id).toBe("m1");
});
it("deduplicates cloud meetings and local drafts", async () => {
  m.drafts.mockResolvedValue([mockMeeting({ id: "same" })]);
  const { result } = renderHook(() => useDashboardMeetings("u1", 0, vi.fn()));
  act(() => m.callback(snapshot("same")));
  await waitFor(() => expect(m.drafts).toHaveBeenCalled());
  expect(result.current.meetings).toHaveLength(1);
});
it("shows one entry for a linked draft and its Meet activity, then replaces it when the audio is saved", async () => {
  const audioUrl = "https://storage.example/recording.webm";
  const draft = mockMeeting({ id: "local-draft", status: "draft", extensionSessionId: "same-session", audioUrl });
  const activity = mockMeeting({ id: "ext_same-session", extensionSessionId: "same-session", duration: 0, segments: [] });
  m.drafts.mockResolvedValue([draft]);
  const { result } = renderHook(() => useDashboardMeetings("u1", 0, vi.fn()));
  act(() => m.callback({ docs: [{ id: activity.id, data: () => activity }] }));
  await waitFor(() => expect(result.current.meetings.map(m => m.id)).toEqual([draft.id]));
  const saved = { ...activity, status: "completed", recordingSavedAt: Date.now(), audioUrl, duration: 3410 };
  act(() => m.callback({ docs: [{ id: activity.id, data: () => saved }] }));
  expect(result.current.meetings.map(m => m.id)).toEqual([activity.id]);
  expect(result.current.backups).toMatchObject([{ draft: { id: draft.id }, meetingId: activity.id }]);
});
it("clears data and ignores old snapshots when switching accounts", async () => {
  const { result, rerender } = renderHook(({ uid }) => useDashboardMeetings(uid, 0, vi.fn()), { initialProps: { uid: "u1" } });
  const oldCallback = m.callback;
  act(() => oldCallback(snapshot("private")));
  rerender({ uid: "u2" });
  act(() => oldCallback(snapshot("stale")));
  expect(result.current.meetings).toEqual([]);
  expect(m.stop).toHaveBeenCalled();
});
it("ends loading and reports read failures", () => {
  const { result } = renderHook(() => useDashboardMeetings("u1", 0, vi.fn()));
  act(() => m.error(new Error("offline")));
  expect(result.current.loading).toBe(false);
  expect(result.current.error).not.toBe("");
});

const localDraft = () => ({
  ...mockMeeting({ id: "draft-1", userId: "u1", status: "draft", duration: 60 }),
  lastModified: 1700000060000,
});
const remoteSnapshot = (meeting: ReturnType<typeof mockMeeting>) => ({
  id: meeting.id, data: () => meeting, exists: () => true,
});

it("removes an expired backup only after the server verifies the completed recording", async () => {
  const draft = localDraft();
  const completion = Date.now() - DRAFT_RETENTION_MS - 1000;
  const meeting = mockMeeting({ id: "cloud-recording", userId: "u1", status: "completed",
    recordingDraftId: draft.id, recordingSavedAt: completion, audioUrl: "https://audio.test/meeting" });
  m.drafts.mockResolvedValue([draft]);
  m.get.mockResolvedValue(remoteSnapshot(meeting));
  const { result } = renderHook(() => useDashboardMeetings("u1", 0));
  act(() => m.callback({ docs: [remoteSnapshot(meeting)] }));
  await waitFor(() => expect(m.remove).toHaveBeenCalledWith(draft.id, draft));
  expect(m.get).toHaveBeenCalledWith(meeting.id);
  expect(result.current.meetings).toEqual([meeting]);
  expect(result.current.backups).toEqual([]);
});

it("honors the 12-hour retention and supports early deletion of just the linked draft", async () => {
  const draft = localDraft();
  const completion = Date.now();
  const meeting = mockMeeting({ id: "cloud-recording", userId: "u1", status: "completed",
    recordingDraftId: draft.id, recordingSavedAt: completion, audioUrl: "https://audio.test/meeting" });
  m.drafts.mockResolvedValue([draft]);
  m.get.mockResolvedValue(remoteSnapshot(meeting));
  const { result } = renderHook(() => useDashboardMeetings("u1", 0));
  act(() => m.callback({ docs: [remoteSnapshot(meeting)] }));
  await waitFor(() => expect(result.current.backups[0]?.expiresAt).toBe(completion + DRAFT_RETENTION_MS));
  expect(m.remove).not.toHaveBeenCalled();
  await act(async () => {
    expect(await result.current.removeBackup(result.current.backups[0])).toBe(true);
  });
  expect(m.remove).toHaveBeenCalledExactlyOnceWith(draft.id, draft);
  expect(result.current.meetings).toEqual([meeting]);
});

it("keeps a draft when its apparent match has different speech, even with the same title and duration", async () => {
  const draft = localDraft();
  const meeting = mockMeeting({ id: "different-recording", userId: "u1", status: "completed",
    createdAt: draft.createdAt, title: draft.title, duration: draft.duration, audioUrl: "https://audio.test/different" });
  m.drafts.mockResolvedValue([draft]);
  const { result } = renderHook(() => useDashboardMeetings("u1", 0));
  act(() => m.callback({ docs: [remoteSnapshot(meeting)] }));
  await waitFor(() => expect(result.current.meetings).toHaveLength(2));
  expect(result.current.backups).toEqual([]);
  expect(m.remove).not.toHaveBeenCalled();
});

it("recognizes legacy audio with the same timeline and multiple matching transcript segments", async () => {
  const segments = ["Câu kiểm thử giọng nói thứ nhất", "Câu kiểm thử giọng nói thứ hai", "Câu kiểm thử giọng nói thứ ba"]
    .map((text, index) => mockSegment({ start: index * 10, end: index * 10 + 4, text }));
  const meeting = mockMeeting({ id: "legacy-recording", userId: "u1", status: "completed",
    audioUrl: "https://audio.test/legacy", segments });
  const draft = { ...localDraft(), segments, cleanup: { meetingId: meeting.id, expiresAt: Date.now() + DRAFT_RETENTION_MS } };
  m.drafts.mockResolvedValue([draft]);
  const { result } = renderHook(() => useDashboardMeetings("u1", 0));
  act(() => m.callback({ docs: [remoteSnapshot(meeting)] }));
  await waitFor(() => expect(result.current.backups[0]?.meetingId).toBe(meeting.id));
  expect(result.current.meetings).toEqual([meeting]);
});
