import { describe, it, expect, vi, beforeEach } from "vitest";
const { get, load, balance, readAttendance, loadActivity } = vi.hoisted(() => ({
  get: vi.fn(), load: vi.fn(), balance: vi.fn(), readAttendance: vi.fn(), loadActivity: vi.fn(),
}));
vi.mock("@/app/lib/firebase-admin", () => ({ getAdminDb: () => ({ collection: () => ({ where: () => ({ limit: () => ({ get }) }) }) }) }));
vi.mock("@/app/lib/minute-account", () => ({ getMinuteBalance: balance }));
vi.mock("@/app/lib/meeting-content", () => ({ loadMeetingContent: load }));
vi.mock("@/app/lib/share-attendance", () => ({ readShareAttendance: readAttendance }));
vi.mock("@/app/lib/meeting-activity", () => ({ loadMeetingActivity: loadActivity }));
import { GET } from "@/app/api/share/[token]/route";
import { completeSpeakers } from "@/app/lib/speakers";
import { buildSharePreview } from "@/app/lib/share-preview";
import { mockMeeting, mockSegment } from "@/tests/helpers/fixtures";
const request = () => GET(new Request("http://localhost/api/share/token"), { params: Promise.resolve({ token: "token" }) });
beforeEach(() => {
  vi.clearAllMocks();
  balance.mockResolvedValue({ canUsePremium: true });
  load.mockImplementation(async m => ({ ...m, segments: [mockSegment()] }));
  readAttendance.mockResolvedValue(undefined);
});
describe("public share", () => {
  it("serves full content anonymously and excludes private metadata", async () => {
    get.mockResolvedValue({ docs: [{ id: "m1", data: () => mockMeeting({ userId: "secret", jobId: "internal", shareToken: "token", contentPaged: true }) }] });
    const response = await request();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.segments).toHaveLength(1);
    expect(body.userId).toBeUndefined();
    expect(body.jobId).toBeUndefined();
    expect(body.shareToken).toBeUndefined();
    expect(body.sharedAttendance).toBeUndefined();
    expect(loadActivity).not.toHaveBeenCalled();
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
  it("exposes attendance and attributed counts to a guest only after the link is opted in", async () => {
    const participants = [{ id: "meet-private-id", name: "Lan" }, { id: "unlinked", name: "Minh" }];
    get.mockResolvedValue({ docs: [{ id: "m1", data: () => mockMeeting({ userId: "owner", shareToken: "token" }) }] });
    load.mockImplementationOnce(async meeting => ({ ...meeting, segments: [
      mockSegment({ participantId: participants[0].id, start: 0, end: 10 }),
      mockSegment({ participantId: participants[1].id, start: 12, end: 17, uncertain: true }),
      mockSegment({ speakerId: "anonymous", start: 18, end: 20 }),
    ] }));
    readAttendance.mockResolvedValueOnce(true);
    loadActivity.mockResolvedValueOnce({
      participants,
      attendanceObservations: [0, 5000, 10000].map(at => ({ id: String(at), at, participants, complete: true })),
      chatMessages: [{ id: "c1", sender: "Lan", text: "Có mặt", timestamp: 1, participantId: participants[0].id }],
    });
    const response = await request();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(readAttendance).toHaveBeenCalledWith("m1", "token");
    expect(body.sharedAttendance).toEqual([
      { name: "Lan", observedSeconds: 10, firstSeen: 0, lastSeen: 10000, commentCount: 1, comments: [{ text: "Có mặt", timestamp: 1 }], speakingSeconds: 10 },
      { name: "Minh", observedSeconds: 10, firstSeen: 0, lastSeen: 10000, commentCount: 0, speakingSeconds: null },
    ]);
    expect(body.chatMessages).toHaveLength(1);
    expect(body).not.toHaveProperty("attendanceObservations");
    expect(body).not.toHaveProperty("participants");
    expect(body.sharedAttendance[0]).not.toHaveProperty("participantId");
  });
  it.each([{ docs: [] }, { docs: [{ id: "m1", data: () => mockMeeting({ isDeleted: true }) }] }])("rejects absent or deleted meetings", async ({ docs }) => {
    get.mockResolvedValue({ docs });
    expect((await request()).status).toBe(404);
    expect(load).not.toHaveBeenCalled();
  });
  it("rejects an existing link when the owner loses premium access", async () => {
    get.mockResolvedValue({ docs: [{ id: "m1", data: () => mockMeeting({ userId: "owner" }) }] });
    balance.mockResolvedValue({ canUsePremium: false });
    expect((await request()).status).toBe(404);
    expect(load).not.toHaveBeenCalled();
  });
});
it("keeps only compact transcript rows from the first minute", () => {
  const segments = [
    mockSegment({ id: "outside", start: 60 }),
    mockSegment({ id: "second", start: 59, text: "m".repeat(900), participantId: "private" }),
    mockSegment({ id: "first", start: 0, text: "Mở đầu" }),
    mockSegment({ id: "blank", start: 5, text: " " }),
  ];
  expect(buildSharePreview(segments)).toEqual([
    { id: "first", start: 0, text: "Mở đầu", speakerId: segments[2].speakerId },
    { id: "second", start: 59, text: "m".repeat(600), speakerId: segments[1].speakerId },
  ]);
});
it("makes missing speaker IDs editable without assigning another person's name", () => {
  const segments = [mockSegment({ speakerId: "SPEAKER_-1" }), mockSegment({ speakerId: "SPEAKER_-1" })];
  const speakers = completeSpeakers([], segments);
  expect(speakers).toHaveLength(1);
  expect(speakers[0].name).toBe("Chưa xác định");
  expect(completeSpeakers([{ ...speakers[0], name: "Lan" }], segments)[0].name).toBe("Lan");
});
