import { afterEach, describe, expect, it, vi } from "vitest";
import { canonicalMeetUrl, personalBotEnabled, personalBotProfileId, workerAuthorized } from "@/app/lib/personal-bots";

const data = vi.hoisted(() => ({
  owner: "account-a",
  read: vi.fn(),
  update: vi.fn(),
}));

vi.mock("@/app/lib/extension-auth", () => ({
  verifyExtensionAuth: async () => ({ uid: data.owner }),
}));
vi.mock("@/app/lib/firebase-admin", () => ({
  getAdminDb: () => ({
    collection: () => ({ doc: (id: string) => ({ id }) }),
    runTransaction: (work: (tx: unknown) => unknown) => work({ get: data.read, update: data.update }),
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("personal Meet bot ownership", () => {
  it("uses distinct profile directories and accepts only real Meet links", () => {
    expect(personalBotProfileId("account-a")).toMatch(/^[a-f0-9]{64}$/);
    expect(personalBotProfileId("account-a")).not.toBe(personalBotProfileId("account-b"));
    expect(canonicalMeetUrl("https://meet.google.com/sht-jyeo-sfz?authuser=1")).toBe("https://meet.google.com/sht-jyeo-sfz");
    for (const fake of ["https://meet.google.com.attacker.test/sht-jyeo-sfz", "https://x@meet.google.com/sht-jyeo-sfz", "http://meet.google.com/sht-jyeo-sfz"]) {
      expect(canonicalMeetUrl(fake)).toBeNull();
    }
  });

  it("enables only pilot accounts and authenticates the private worker", () => {
    vi.stubEnv("PERSONAL_BOT_WORKER_SECRET", "worker-secret");
    vi.stubEnv("PERSONAL_BOT_PILOT_UIDS", "account-a, account-b");
    expect(personalBotEnabled("account-a")).toBe(true);
    expect(personalBotEnabled("account")).toBe(false);
    expect(workerAuthorized(new Request("https://app.test"))).toBe(false);
    expect(workerAuthorized(new Request("https://app.test", { headers: { Authorization: "Bearer worker-secret" } }))).toBe(true);
  });

  it("does not let other accounts stop a job", async () => {
    vi.stubEnv("PERSONAL_BOT_WORKER_SECRET", "worker-secret");
    vi.stubEnv("PERSONAL_BOT_PILOT_UIDS", "account-a, account-b");
    const { POST } = await import("@/app/api/personal-bots/route");
    const stop = () => POST(new Request("https://app.test/api/personal-bots", {
      method: "POST",
      body: JSON.stringify({ action: "cancel", id: "79cc3700-653d-432f-9221-c1f25695e7e0" }),
    }));
    data.read.mockResolvedValue({ data: () => ({ uid: "account-b", state: "recording" }) });
    expect((await stop()).status).toBe(404);
    expect(data.update).not.toHaveBeenCalled();
    data.read.mockResolvedValue({ data: () => ({ uid: "account-a", state: "recording" }) });
    expect((await stop()).status).toBe(200);
    expect(data.update).toHaveBeenCalledWith(expect.anything(), { cancelRequested: true });
  });
});
