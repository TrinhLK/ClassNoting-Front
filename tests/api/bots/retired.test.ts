import { afterEach, expect, it, vi } from "vitest";
import { POST as joinMeeting } from "@/app/api/bots/join/route";
import { GET as listPersonalBots, POST as schedulePersonalBot } from "@/app/api/personal-bots/route";
import { POST as work } from "@/app/api/personal-bots/worker/route";

vi.mock("@/app/lib/firebase-admin", () => ({
  getAdminDb: () => { throw new Error("A retired bot must not create or claim work"); },
}));

afterEach(() => vi.unstubAllEnvs());

it("returns Gone for both old bot entry points", () => {
  expect(joinMeeting().status).toBe(410);
  expect(listPersonalBots().status).toBe(410);
  expect(schedulePersonalBot().status).toBe(410);
});

it("rejects new profiles and stops the existing worker from claiming schedules", async () => {
  vi.stubEnv("PERSONAL_BOT_WORKER_SECRET", "worker-secret");
  const message = (action: string) => new Request("https://app.test/api/personal-bots/worker", {
    method: "POST",
    headers: { Authorization: "Bearer worker-secret" },
    body: JSON.stringify({ action }),
  });
  const result = await work(message("claim"));
  expect(result.status).toBe(200);
  await expect(result.json()).resolves.toEqual({ job: null });
  expect((await work(message("profile"))).status).toBe(410);
});
