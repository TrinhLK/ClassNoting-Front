import { expect, it } from "vitest";
import { sourceRevision } from "@/app/lib/secure-summary";
import type { PagedMeeting } from "@/app/lib/meeting-content";

it("compares paged meeting revisions by content rather than Firestore field order", () => {
  const saved = {
    contentPaged: true,
    contentGeneration: "rev-1",
    speakers: [{ id: "s1", name: "Lan", color: "blue" }],
    chatMessages: [{ sender: "Lan", text: "Chào", timestamp: 1000 }],
  } as PagedMeeting;
  const reread = {
    ...saved,
    speakers: [{ name: "Lan", color: "blue", id: "s1" }],
    chatMessages: [{ timestamp: 1000, text: "Chào", sender: "Lan" }],
  } as PagedMeeting;
  expect(sourceRevision(reread)).toBe(sourceRevision(saved));
  expect(sourceRevision({ ...reread, contentGeneration: "rev-2" })).not.toBe(sourceRevision(saved));
  expect(sourceRevision({ ...reread, speakers: [{ ...reread.speakers[0], name: "Linh" }] })).not.toBe(sourceRevision(saved));
});
