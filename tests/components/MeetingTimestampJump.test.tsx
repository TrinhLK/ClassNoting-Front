import { beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { mockMeeting, mockSegment, mockSpeaker } from "@/tests/helpers/fixtures";
import { MEETING_STATUS } from "@/app/lib/constants";
import MeetingDetailState from "@/app/components/MeetingDetailState";
import type { SharedPlaybackControls } from "@/app/hooks/useSharedPlayback";

vi.mock("@/app/context/GlobalUIProvider", () => {
  const ui = { toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }, confirm: vi.fn() };
  return { useGlobalUI: () => ui };
});
vi.mock("@/app/hooks/useMinuteBalance", () => ({ useMinuteBalance: () => null }));
vi.mock("@/app/hooks/useExport", () => ({ useExport: () => ({}) }));
vi.mock("@/app/components/Meeting/Header", () => ({ default: () => null }));
vi.mock("@/app/components/Meeting/RefinementControl", () => ({ default: () => null }));

const word = (text: string, start: number, end: number) => ({ word: text, start, end });
const speakers = [mockSpeaker(), mockSpeaker({ id: "SPEAKER_01", name: "Người nói 2" })];
const first = mockSegment({ id: "s1", start: 0, end: 5, text: "mở đầu", words: [word("mở", 0, 1), word("đầu", 1, 5)] });
const target = mockSegment({ id: "s2", speakerId: "SPEAKER_01", start: 2011.4, end: 2020, text: "không in lịch",
  words: [word("không", 2011.4, 2012), word("in", 2012, 2013), word("lịch", 2013, 2020)] });
const meeting = mockMeeting({ status: MEETING_STATUS.COMPLETED, duration: 3000, speakers, segments: [first, target],
  summary: "- [33:31] Chính sách lịch Tết" });
const props = { meeting, audioSrc: "https://example.test/a.mp3", onBack: vi.fn(), onEdit: vi.fn() };

let play: ReturnType<typeof vi.fn>;
let scrollTo: ReturnType<typeof vi.fn>;
beforeEach(() => {
  play = vi.fn(async () => {});
  scrollTo = vi.fn();
  HTMLMediaElement.prototype.play = play as unknown as HTMLMediaElement["play"];
  HTMLMediaElement.prototype.pause = vi.fn();
  Element.prototype.scrollTo = scrollTo as unknown as Element["scrollTo"];
});

const jumpWords = (root: HTMLElement) => [...root.querySelectorAll('[aria-current="location"]')].map(el => el.textContent);
const clickMark = async () => fireEvent.click(await screen.findByRole("button", { name: "[33:31]" }));

it("moves the transcript and the paused audio, and highlights only the first word", async () => {
  const { container } = render(<MeetingDetailState {...props} />);
  await clickMark();
  expect(container.querySelector("audio")!.currentTime).toBe(2011);
  expect(screen.getByLabelText("Vị trí phát audio")).toHaveValue("2011");
  expect(play).not.toHaveBeenCalled();
  expect(scrollTo).toHaveBeenCalledTimes(1);
  expect(jumpWords(container)).toEqual(["không"]);
  expect(container.querySelectorAll(".bg-green-200")).toHaveLength(1);
  // Inside the segment the row would normally be painted as active.
  expect(container.querySelector('[data-segment-id="s2"] .border-indigo-200')).toBeNull();
});

it("scrolls again on a second click, and drops the highlight when the user seeks", async () => {
  const { container } = render(<MeetingDetailState {...props} />);
  await clickMark();
  await clickMark();
  expect(scrollTo).toHaveBeenCalledTimes(2);
  fireEvent.change(screen.getByLabelText("Vị trí phát audio"), { target: { value: "2" } });
  expect(jumpWords(container)).toEqual([]);
  expect(scrollTo).toHaveBeenCalledTimes(2);
});

it("shows all speakers again when the filter hides the target", async () => {
  const { container } = render(<MeetingDetailState {...props} />);
  fireEvent.click(screen.getAllByRole("button", { name: "Người nói 1" })[0]);
  expect(container.querySelector('[data-segment-id="s2"]')).toBeNull();
  await clickMark();
  expect(jumpWords(container)).toEqual(["không"]);
  expect(scrollTo).toHaveBeenCalledTimes(1);
});

it("highlights the first word of a manually edited segment", async () => {
  const edited = { ...meeting, segments: [first, { ...target, text: "Nội dung đã sửa" }] };
  const { container } = render(<MeetingDetailState {...props} meeting={edited} />);
  await clickMark();
  expect(jumpWords(container)).toEqual(["Nội"]);
  expect(container.querySelector('[data-segment-id="s2"] p')!.textContent).toBe("Nội dung đã sửa");
});

it("waits for the right transcript page before scrolling", async () => {
  const selectPage = vi.fn();
  const paging = (page: number, segments?: typeof meeting.segments) => ({
    page, pageCount: 5, selectPage, prefetchPage: vi.fn(), loadChat: vi.fn(), loadAttendance: vi.fn(),
    transcript: segments ? { data: { segments }, status: "ready" } : { status: "loading" },
    chatCount: 0, participantCount: 0,
  }) as unknown as SharedPlaybackControls;
  const { container, rerender } = render(<MeetingDetailState {...props} sharedPlayback={paging(0, [first])} />);
  await clickMark();
  expect(selectPage).toHaveBeenLastCalledWith(3);
  expect(jumpWords(container)).toEqual([]);
  act(() => rerender(<MeetingDetailState {...props} sharedPlayback={paging(3)} />));
  scrollTo.mockClear();
  act(() => rerender(<MeetingDetailState {...props} sharedPlayback={paging(3, [target])} />));
  expect(scrollTo).toHaveBeenCalledTimes(1);
  expect(jumpWords(container)).toEqual(["không"]);
});
