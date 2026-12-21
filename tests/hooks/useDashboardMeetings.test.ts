import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
type TestRow = ReturnType<typeof mockMeeting>;
const m = vi.hoisted(() => ({ list: vi.fn(), drafts: vi.fn(), get: vi.fn(), remove: vi.fn(), schedule: vi.fn(),
  resolve: undefined as unknown as (rows: TestRow[]) => void, reject: undefined as unknown as (error: Error) => void }));
vi.mock("@/app/lib/db/dashboard-meetings", () => ({ readDashboardMeetings: m.list, readSavedMeeting: m.get }));
vi.mock("@/app/lib/indexedDB", () => ({ getAllDraftsMeta: m.drafts, deleteDraft: m.remove, scheduleDraftCleanup: m.schedule }));
import { useDashboardMeetings } from "@/app/hooks/useDashboardMeetings";
import { DRAFT_RETENTION_MS } from "@/app/lib/draft-retention";
import { mockMeeting, mockSegment } from "@/tests/helpers/fixtures";
const snapshot = (id: string) => [mockMeeting({ id })];
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  m.list.mockImplementation(() => new Promise((resolve, reject) => { m.resolve = resolve; m.reject = reject; }));
  m.drafts.mockResolvedValue([]);
  m.get.mockResolvedValue(undefined);
  m.remove.mockResolvedValue(true);
});
it("shows the metadata list without waiting for local drafts", async () => {
  m.drafts.mockReturnValue(new Promise(() => {}));
  const { result } = renderHook(() => useDashboardMeetings("u1", 0, vi.fn()));
  await act(async () => m.resolve(snapshot("m1")));
  expect(result.current.loading).toBe(false);
  expect(result.current.meetings[0].id).toBe("m1");
});
it("refreshes metadata after an explicit dashboard update", async () => {
  const { result, rerender } = renderHook(({ signal }) => useDashboardMeetings("u1", signal), { initialProps: { signal: 0 } });
  await act(async () => m.resolve(snapshot("m1")));
  rerender({ signal: 1 });
  expect(result.current.loading).toBe(false);
  expect(result.current.meetings[0].id).toBe("m1");
  await act(async () => m.resolve(snapshot("m2")));
  expect(m.list).toHaveBeenCalledTimes(2);
  expect(result.current.meetings[0].id).toBe("m2");
});
it("deduplicates cloud meetings and local drafts", async () => {
  m.drafts.mockResolvedValue([mockMeeting({ id: "same" })]);
  const { result } = renderHook(() => useDashboardMeetings("u1", 0, vi.fn()));
  await act(async () => m.resolve(snapshot("same")));
  await waitFor(() => expect(m.drafts).toHaveBeenCalled());
  expect(result.current.meetings).toHaveLength(1);
});
it("shows one entry for a linked draft and its Meet activity, then replaces it when the audio is saved", async () => {
  const audioUrl = "https://storage.example/recording.webm";
  const draft = mockMeeting({ id: "local-draft", userId: "u1", status: "draft", extensionSessionId: "same-session", audioUrl });
  const activity = mockMeeting({ id: "ext_same-session", userId: "u1", extensionSessionId: "same-session", duration: 0, segments: [] });
  m.drafts.mockResolvedValue([draft]);
  const { result } = renderHook(() => useDashboardMeetings("u1", 0, vi.fn()));
  m.get.mockResolvedValue(activity);
  await act(async () => m.resolve([activity]));
  await waitFor(() => expect(result.current.meetings.map(m => m.id)).toEqual([draft.id]));
  const saved = { ...activity, status: "completed", recordingSavedAt: Date.now(), audioUrl, duration: 3410 };
  act(() => result.current.refresh());
  await act(async () => m.resolve([saved]));
  expect(result.current.meetings.map(m => m.id)).toEqual([activity.id]);
  expect(result.current.backups).toMatchObject([{ draft: { id: draft.id }, meetingId: activity.id }]);
});
it("keeps a saved recording as one card while it is being re-summarized, and keeps its local backup", async () => {
  const draft = mockMeeting({ id: "cntt5-draft", userId: "u1", status: "draft", duration: 862 });
  m.drafts.mockResolvedValue([draft]);
  const notify = vi.fn();
  const { result } = renderHook(() => useDashboardMeetings("u1", 0, notify));
  await act(async () => m.resolve([mockMeeting({ id: "cntt5", userId: "u1", status: "summarizing", duration: 862,
    recordingDraftId: draft.id, recordingSavedAt: Date.now(), audioUrl: "https://audio.test/cntt5" })]));
  await waitFor(() => expect(m.drafts).toHaveBeenCalled());
  expect(result.current.meetings.map(meeting => meeting.id)).toEqual(["cntt5"]);
  expect(result.current.backups).toEqual([]);
  expect(m.remove).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
});
it("clears data and ignores old snapshots when switching accounts", async () => {
  const { result, rerender } = renderHook(({ uid }) => useDashboardMeetings(uid, 0, vi.fn()), { initialProps: { uid: "u1" } });
  await act(async () => m.resolve(snapshot("private")));
  act(() => result.current.refresh());
  const oldRequest = m.list.mock.calls[1][1] as AbortSignal;
  const oldResolve = m.resolve;
  rerender({ uid: "u2" });
  await act(async () => oldResolve(snapshot("stale")));
  expect(result.current.meetings).toEqual([]);
  expect(oldRequest.aborted).toBe(true);
});
it("ends loading and reports read failures", async () => {
  const { result } = renderHook(() => useDashboardMeetings("u1", 0, vi.fn()));
  await act(async () => m.reject(new Error("offline")));
  expect(result.current.loading).toBe(false);
  expect(result.current.error).not.toBe("");
});

const localDraft = () => ({
  ...mockMeeting({ id: "draft-1", userId: "u1", status: "draft", duration: 60 }),
  lastModified: 1700000060000,
});

it("removes an expired backup only after the server verifies the completed recording", async () => {
  const draft = localDraft();
  const completion = Date.now() - DRAFT_RETENTION_MS - 1000;
  const meeting = mockMeeting({ id: "cloud-recording", userId: "u1", status: "completed",
    recordingDraftId: draft.id, recordingSavedAt: completion, audioUrl: "https://audio.test/meeting" });
  m.drafts.mockResolvedValue([draft]);
  m.get.mockResolvedValue(meeting);
  const { result } = renderHook(() => useDashboardMeetings("u1", 0));
  await act(async () => m.resolve([meeting]));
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
  m.get.mockResolvedValue(meeting);
  const { result } = renderHook(() => useDashboardMeetings("u1", 0));
  await act(async () => m.resolve([meeting]));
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
  await act(async () => m.resolve([meeting]));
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
  m.get.mockResolvedValue(meeting);
  const projected = { ...meeting, segments: [] };
  await act(async () => m.resolve([projected]));
  await waitFor(() => expect(result.current.backups[0]?.meetingId).toBe(meeting.id));
  expect(result.current.meetings).toEqual([projected]);
});
it("paints the list stored on this device after a reload, then replaces it with the fresh one", async () => {
  const { storeDashboard } = await import("@/app/lib/db/dashboard-cache");
  storeDashboard("reload-user", [mockMeeting({ id: "stored", userId: "reload-user" })]);
  const { result } = renderHook(() => useDashboardMeetings("reload-user", 0));
  expect(result.current.loading).toBe(false);
  expect(result.current.meetings.map(meeting => meeting.id)).toEqual(["stored"]);
  await act(async () => m.resolve([mockMeeting({ id: "fresh", userId: "reload-user" })]));
  expect(result.current.meetings.map(meeting => meeting.id)).toEqual(["fresh"]);
  expect(localStorage.getItem("eznoting:dashboard:v1:reload-user")).toContain("fresh");
});
