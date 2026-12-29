import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import TranscriptView from "@/app/components/Live/TranscriptView";

const seg = (speaker: number, content: string, start: number, extra = {}) =>
  ({ speaker, content, words: [{ word: content, start, end: start + 1 }], ...extra });

describe("TranscriptView", () => {
  it("lists turns by speaker, numbering microphone and tab voices in one sequence", () => {
    render(<TranscriptView onClear={vi.fn()} interims={["Đang nói dở"]} segments={[
      seg(10000, "Chào bạn.", 0), seg(10000, "Khỏe không?", 2), seg(0, "Mình khỏe.", 4),
      seg(-1, "Ừ.", 6), seg(-1, "Vừa chốt.", 8, { pending: true }),
    ]} />);
    expect(screen.getAllByRole("listitem").map(item => item.textContent)).toEqual([
      "Người nói 1: Chào bạn. Khỏe không?",
      "Người nói 2: Mình khỏe.",
      "Chưa xác định: Ừ.",
      "Đang nhận diện người nói: Vừa chốt.",
    ]);
    expect(screen.getByText("Đang nói dở ...")).toBeTruthy();
  });

  it("does not pull the reader down while they are looking at earlier text", () => {
    const { container, rerender } = render(<TranscriptView onClear={vi.fn()} interims={[]} segments={[seg(0, "Một", 0)]} />);
    const box = container.querySelector(".overflow-y-auto") as HTMLDivElement;
    Object.defineProperty(box, "scrollHeight", { value: 2000, configurable: true });
    Object.defineProperty(box, "clientHeight", { value: 400, configurable: true });
    rerender(<TranscriptView onClear={vi.fn()} interims={["a"]} segments={[seg(0, "Một", 0)]} />);
    expect(box.scrollTop).toBe(2000);
    box.scrollTop = 100;
    box.dispatchEvent(new Event("scroll", { bubbles: true }));
    rerender(<TranscriptView onClear={vi.fn()} interims={["b"]} segments={[seg(0, "Một", 0)]} />);
    expect(box.scrollTop).toBe(100);
  });
});
