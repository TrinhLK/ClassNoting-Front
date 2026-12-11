import { expect, it } from "vitest";
import { collectRecordingHistory } from "../../scripts/backfill-recording-history.mjs";

const before = Date.parse("2026-12-09T00:00:00Z");
const after = Date.parse("2026-12-10T03:10:25Z");

it("recovers genuine earlier recordings once and ignores sample, upload, backup, and metered entries", () => {
  const original = { userId: "u1", createdAt: before, duration: 120, status: "completed" };
  const audio = "https://firebasestorage.googleapis.com/v0/b/test/o/audio.webm";
  const meeting = { ...original, id: "live-a", audioUrl: audio + "?token=old" };
  const result = collectRecordingHistory([
    meeting,
    { ...meeting, id: "live-a-copy", audioUrl: audio + "?token=new" },
    { ...meeting, id: "live_live-a_refine" },
    { ...original, id: "upload1", source: "upload" },
    { ...original, id: "unknown-uuid" },
    { ...original, id: "live-new", createdAt: after },
    { ...original, id: "live-metered" },
    { ...original, id: "live-demo", audioUrl: "/demo.mp3" },
    { ...original, id: "ext_linked", duration: 30 },
    { ...original, id: "another-id", source: "extension", extensionSessionId: "ext_linked", duration: 30 },
    { ...original, id: "live-corrupt", duration: 1_700_000_000 },
  ], [
    { id: "live-a", hostId: "u1", startedAt: before, status: "ended", segments: [{ end: 120 }] },
    { id: "live-metered", hostId: "u1", startedAt: before, status: "ended", metered: true, segments: [{ end: 120 }] },
    { id: "live-orphan", hostId: "u1", startedAt: before, status: "ended", segments: [{ end: 32.75 }] },
    { id: "live-open", hostId: "u2", startedAt: before, status: "live", segments: [{ end: 95 }] },
  ], [{ id: "ext_linked", ownerUid: "u1" }]);
  expect([...result]).toEqual([["u1", { recordings: 3, recordedMs: 182_750 }]]);
});
