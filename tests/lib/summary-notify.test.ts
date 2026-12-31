import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { askSummaryNotifications, notifySummaryDone } from "@/app/lib/summary-notify";
import { waitForServerSummary } from "@/app/lib/summary-wait";

const mock = vi.hoisted(() => ({ success: vi.fn(), read: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: mock.success } }));
vi.mock("@/app/lib/meeting-issues-client", () => ({ noticesChanged: "meeting-notices-changed" }));
vi.mock("@/app/lib/db/owner-meeting-view", () => ({ readOwnerMeetingView: mock.read }));

const shown: { title: string; body?: string; onclick?: () => void; close: () => void }[] = [];
const requestPermission = vi.fn(async () => "granted");
class FakeNotification {
  static permission = "default";
  static requestPermission = requestPermission;
  onclick?: () => void;
  close = vi.fn();
  body?: string;
  constructor(public title: string, options: { body?: string }) { this.body = options.body; shown.push(this); }
}

beforeEach(() => {
  vi.clearAllMocks();
  shown.length = 0;
  localStorage.clear();
  FakeNotification.permission = "default";
  vi.stubGlobal("Notification", FakeNotification);
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

it("asks for permission once per device", () => {
  askSummaryNotifications();
  askSummaryNotifications();
  expect(requestPermission).toHaveBeenCalledTimes(1);
});

it("notifies from the browser only when the user is elsewhere, and opens the meeting on click", () => {
  FakeNotification.permission = "granted";
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  notifySummaryDone({ id: "m1", title: "Phase 20" });
  expect(shown).toHaveLength(1);
  expect(shown[0]).toMatchObject({ title: "Đã tóm tắt xong", body: "Phase 20" });
  shown[0].onclick!();
  expect(open).toHaveBeenCalledWith("/meeting/m1", "_blank", "noopener");

  vi.mocked(document.hasFocus).mockReturnValue(true);
  notifySummaryDone({ id: "m1", title: "Phase 20" });
  expect(shown).toHaveLength(1);
  expect(mock.success).toHaveBeenCalledTimes(2);
});

it("follows a cut-off run until the server finishes, and gives up when it never started", async () => {
  vi.useFakeTimers();
  const run = { operationId: "op", startedAt: Date.now() };
  const stage = (value: string) => ({ summaryProgress: { operationId: "op", stage: value } });
  const user = {} as Parameters<typeof waitForServerSummary>[0];
  mock.read.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(stage("generating")).mockResolvedValue(stage("completed"));
  const done = waitForServerSummary(user, "m1", run, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await done).toBe("done");
  mock.read.mockResolvedValue(stage("preparing"));
  const failed = waitForServerSummary(user, "m1", run, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await failed).toBe("failed");
});
