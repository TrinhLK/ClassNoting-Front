import React from "react";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ExtLiveInsight from "@/app/components/Meeting/ExtLiveInsight";
import { requestSegmentSummary } from "@/app/lib/api";
import type { ExtLiveSegment } from "@/app/lib/ext-sessions";

vi.mock("@/app/lib/api", () => ({ requestSegmentSummary: vi.fn() }));

const seg = (id: string, text: string, speaker = "Trình Lê Khánh"): ExtLiveSegment => ({
  id,
  speaker,
  text,
  start: 0,
  end: 1,
});

const longText = (words: number) => Array(words).fill("từ").join(" ");

afterEach(() => { vi.useRealTimers(); });
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(requestSegmentSummary).mockReset().mockResolvedValue("Ý chính cuộc họp");
});

it("chưa đến nhịp thì chưa gọi tóm tắt", async () => {
  render(<ExtLiveInsight extensionSessionId="ext-test" segments={[seg("s1", longText(10))]} />);
  await act(async () => {});
  expect(vi.mocked(requestSegmentSummary)).not.toHaveBeenCalled();
  expect(screen.getByText(/AI tóm tắt theo nhịp/i)).toBeTruthy();
});

it("gom nội dung mới đến cuối nhịp rồi hiển thị", async () => {
  const { rerender } = render(<ExtLiveInsight extensionSessionId="ext-test" segments={[seg("s1", longText(10))]} />);
  rerender(<ExtLiveInsight extensionSessionId="ext-test" segments={[seg("s1", longText(10)), seg("s2", longText(35))]} />);
  await tick();
  expect(vi.mocked(requestSegmentSummary)).toHaveBeenCalledTimes(1);
  const [text, sessionId] = vi.mocked(requestSegmentSummary).mock.calls[0];
  expect(sessionId).toMatch(/^live-[0-9a-f-]{36}$/);
  expect(text).toContain("Trình Lê Khánh");
  expect(vi.mocked(requestSegmentSummary).mock.calls[0][3]).toEqual({ kind: "extension", id: "ext-test" });
  expect(screen.getByText("Ý chính cuộc họp")).toBeTruthy();
});

it("nhịp sau chỉ tóm tắt phần câu mới (không lặp)", async () => {

  const { rerender } = render(
    <ExtLiveInsight extensionSessionId="ext-test" segments={[seg("s1", longText(45))]} />
  );
  await tick();
  expect(vi.mocked(requestSegmentSummary)).toHaveBeenCalledTimes(1);
  const fresh = Array(45).fill("mới").join(" ");
  rerender(
    <ExtLiveInsight extensionSessionId="ext-test" segments={[seg("s1", longText(45)), seg("s2", fresh)]} />
  );
  await tick();
  expect(vi.mocked(requestSegmentSummary)).toHaveBeenCalledTimes(2);
  // Nhịp 2 chỉ chứa câu mới s2 (~45 từ + tên người nói), không gộp lại s1 (~90 từ)
  const secondText = vi.mocked(requestSegmentSummary).mock.calls[1][0] as string;
  expect(secondText).toContain("mới");
  expect(secondText.split(/\s+/).length).toBeLessThan(60);

});

it("follows rolling segment IDs, keeps context and skips silence", async () => {
  vi.mocked(requestSegmentSummary).mockResolvedValueOnce("Đề xuất A").mockResolvedValueOnce("Bổ sung B");
  const view = (id: string) => <ExtLiveInsight extensionSessionId="ext-test" segments={[seg(id, id)]} />;
  const { rerender } = render(view("A"));
  await tick();
  rerender(view("B"));
  await tick();
  rerender(view("C"));
  await tick();
  await tick();
  expect(requestSegmentSummary).toHaveBeenCalledTimes(3);
  expect(vi.mocked(requestSegmentSummary).mock.calls[2].slice(0,3)).toEqual(["Trình Lê Khánh: C", expect.any(String), "Đề xuất A\nBổ sung B"]);
});

it("retains the tail of a long ASR paragraph", async () => {
  render(<ExtLiveInsight extensionSessionId="ext-test" segments={[seg("x","a".repeat(1400)+" hết")]} />);
  await tick();
  await tick();
  expect(vi.mocked(requestSegmentSummary).mock.calls[1][0]).toContain("hết");
});
