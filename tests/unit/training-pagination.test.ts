import { expect, it, vi } from "vitest";

const firestore = vi.hoisted(() => ({
  getDocs: vi.fn(),
  getCountFromServer: vi.fn(),
  query: vi.fn((...parts) => parts),
  startAfter: vi.fn((cursor: unknown) => ({ cursor })),
  limit: vi.fn((size: number) => ({ size })),
}));
vi.mock("@/app/lib/firebase", () => ({ db: {}, storage: {} }));
vi.mock("firebase/firestore", () => ({
  ...firestore,
  collection: () => "training_data",
  orderBy: () => "created_at desc",
}));
import { getTrainingSampleCount, getTrainingSamplePage } from "@/app/lib/trainingData";

it("fetches at most 21 training documents per page and advances from the last displayed document", async () => {
  const docs = Array.from({ length: 22 }, (_, index) => ({
    id: `sample-${index + 1}`,
    data: () => ({ created_at: 1000, transcript: `Mẫu ${index + 1}` }),
  }));
  firestore.getDocs.mockResolvedValueOnce({ docs: docs.slice(0, 21) })
    .mockResolvedValueOnce({ docs: docs.slice(20) });
  firestore.getCountFromServer.mockResolvedValueOnce({ data: () => ({ count: 22 }) });

  const first = await getTrainingSamplePage();
  expect(first.samples).toHaveLength(20);
  expect(first.next).toBe(docs[19]);
  const last = await getTrainingSamplePage(first.next);
  expect(firestore.startAfter).toHaveBeenCalledWith(docs[19]);
  expect(firestore.limit.mock.calls).toEqual([[21], [21]]);
  expect(last.samples.map(sample => sample.id)).toEqual(["sample-21", "sample-22"]);
  expect(last.next).toBeUndefined();
  expect(await getTrainingSampleCount()).toBe(22);
  expect(firestore.getDocs).toHaveBeenCalledTimes(2);
});
