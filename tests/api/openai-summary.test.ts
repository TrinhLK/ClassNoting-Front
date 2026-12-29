import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeRequest } from "@/tests/helpers/fixtures";
import { plainTemplate, spokenText } from "@/app/lib/openai-summary";
import { meetingTemplateInstruction } from "@/app/lib/templates";
import { POST } from "@/app/api/gemini/route";

const access = vi.hoisted(() => ({ personal: false }));
vi.mock("@/app/lib/extension-auth", () => ({ verifyExtensionAuth: async () => ({ uid: "test-user" }) }));
vi.mock("@/app/lib/ai-account", async () => ({
  ...(await vi.importActual<typeof import("@/app/lib/ai-account")>("@/app/lib/ai-account")),
  authorizeAiUsage: async () => ({ apiKey: "gemini-key", personal: access.personal }),
}));

const fetchMock = vi.fn();
const openAi = (text: string, status = "completed") => Response.json({
  status, output: [{ type: "reasoning" }, { type: "message", content: [{ type: "output_text", text }] }],
});
const gemini = () => Response.json({ choices: [{ message: { content: "Biên bản Gemini" } }] });
const run = async (body: Record<string, unknown> = {}) => {
  const res = await POST(makeRequest({
    mode: "full", sessionId: "test-conversation", text: "[00:03] [Lan]: Dùng sai phơ.", ...body,
  }, { ip: crypto.randomUUID() }));
  return { status: res.status, summary: (await res.json()).summary };
};
const urls = () => fetchMock.mock.calls.map(([url]) => new URL(url).hostname);

beforeEach(() => {
  access.personal = false;
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("OPENAI_API_KEY", "openai-key");
});

describe("full reports on OpenAI", () => {
  it("decodes terms, then writes the report with them", async () => {
    fetchMock.mockResolvedValueOnce(openAi("- Cypher ← sai phơ")).mockResolvedValueOnce(openAi("Biên bản OpenAI"));
    expect(await run({ templateStructure: "# MẪU RIÊNG" })).toEqual({ status: 200, summary: "Biên bản OpenAI" });
    const [glossary, report] = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body));
    expect(glossary.input).toContain("LỜI CHÉP:\nDùng sai phơ.");
    expect(report.input).toContain("# MẪU RIÊNG");
    expect(report.input).toContain("- Cypher ← sai phơ\n\nBẢN GHI:\n[00:03] [Lan]: Dùng sai phơ.");
    expect(report.store).toBe(false);
  });

  it("still writes the report when decoding fails", async () => {
    fetchMock.mockResolvedValueOnce(openAi("", "incomplete")).mockResolvedValueOnce(openAi("Biên bản OpenAI"));
    expect((await run()).summary).toBe("Biên bản OpenAI");
  });

  it.each([
    ["an empty balance", () => Response.json({ error: { code: "insufficient_quota" } }, { status: 429 })],
    ["a cut-off report", () => openAi("Nửa biên bản", "incomplete")],
  ])("falls back to Gemini on %s", async (_name, failure) => {
    fetchMock.mockImplementation(async (url: string) => url.includes("openai.com") ? failure() : gemini());
    expect((await run()).summary).toBe("Biên bản Gemini");
    expect(urls()).toEqual(["api.openai.com", "api.openai.com", "generativelanguage.googleapis.com"]);
  });

  it("keeps Gemini for personal keys, live insights and a missing OpenAI key", async () => {
    fetchMock.mockImplementation(async () => gemini());
    await run({ mode: "segment" });
    access.personal = true;
    await run();
    access.personal = false;
    vi.stubEnv("OPENAI_API_KEY", "");
    await run();
    expect(new Set(urls())).toEqual(new Set(["generativelanguage.googleapis.com"]));
  });

  it("sends custom templates as plain text", () => {
    const template = plainTemplate(meetingTemplateInstruction({
      id: "t", name: "t", description: "", sourceMode: "auto", structure: "# MẪU\n\t**Tên:** \"A\"\n\n..........\n\n..........\n\nHết",
    }));
    expect(template).toContain('<mau>\n# MẪU\n **Tên:** "A"\n\n......\n\nHết\n</mau>');
    expect(template).toContain("Không sao chép tên người");
    expect(plainTemplate("# Mẫu có sẵn")).toBe("# Mẫu có sẵn");
  });

  it("strips time and speaker labels from speech", () => {
    expect(spokenText("[00:03] [Lan]: Xin chào\n[12s] Người nói 2: lúc 9:30 họp")).toBe("Xin chào lúc 9:30 họp");
  });
});
