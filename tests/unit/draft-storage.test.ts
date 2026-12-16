import { Blob as NodeBlob } from "node:buffer";
import { expect, it, vi } from "vitest";
import { appendAudioChunks, deleteDraft, getAllDraftsMeta, getDraftFull, saveDraftMeta, scheduleDraftCleanup } from "@/app/lib/indexedDB";

it("retains the first cleanup deadline and rejects deleting a draft that changed", async () => {
  vi.stubGlobal("Blob", NodeBlob);
  const id = crypto.randomUUID();
  const userId = "draft-owner";
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  try {
    await saveDraftMeta({ id, userId, title: "Original" });
    await appendAudioChunks(id, [new Blob(["audio"], { type: "audio/webm" })]);
    const [draft] = await getAllDraftsMeta(userId);
    await scheduleDraftCleanup(draft, "saved-meeting", 2000);
    await scheduleDraftCleanup(draft, "saved-meeting", 3000);
    expect((await getAllDraftsMeta(userId))[0].cleanup).toEqual({ meetingId: "saved-meeting", expiresAt: 2000 });

    clock.mockReturnValue(1100);
    await saveDraftMeta({ id, userId, title: "Edited" });
    expect(await deleteDraft(id, draft)).toBe(false);
    expect((await getDraftFull(id))?.audioBlob.size).toBe(5);

    const [edited] = await getAllDraftsMeta(userId);
    expect(await deleteDraft(id, edited)).toBe(true);
    expect(await getDraftFull(id)).toBeNull();
    await saveDraftMeta({ id, userId, title: "New draft" });
    expect((await getDraftFull(id))?.audioBlob.size).toBe(0);
  } finally {
    clock.mockRestore();
    await deleteDraft(id);
    vi.unstubAllGlobals();
  }
});
