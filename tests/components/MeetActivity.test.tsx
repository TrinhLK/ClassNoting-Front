import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import MeetActivityPanel from "@/app/components/Live/MeetActivityPanel";
import AttendancePanel from "@/app/components/Meeting/AttendancePanel";
import { summarizeParticipants } from "@/app/lib/reports/participant-report";
import { mockMeeting } from "@/tests/helpers/fixtures";

const user = vi.hoisted(() => ({ uid: "owner", getIdToken: async () => "token" }));
vi.mock("@/app/context/AuthContext", () => ({ useAuth: () => ({ user }) }));

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("shows incoming Meet chat and replaces the current roster when someone leaves", async () => {
  vi.useFakeTimers();
  const an = { id: "a", name: "An" };
  const binh = { id: "b", name: "Bình" };
  const fetch = vi.fn()
    .mockImplementationOnce(async () => Response.json({ status: "live", chatMessages: [],
      presence: { id: "first", at: Date.now(), participants: [an, binh], complete: true } }))
    .mockImplementationOnce(async () => Response.json({ status: "live",
      chatMessages: [{ id: "msg", sender: "Bình", text: "Đã vào họp", timestamp: Date.now() }],
      presence: { id: "second", at: Date.now(), participants: [binh], complete: true } }));
  vi.stubGlobal("fetch", fetch);

  await act(async () => { render(<MeetActivityPanel sessionId="test-session" />); });
  fireEvent.click(screen.getByRole("button", { name: "Người tham gia (2)" }));
  expect(screen.getByText("An")).toBeInTheDocument();
  expect(screen.getByText("Bình")).toBeInTheDocument();
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(screen.queryByText("An")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Người tham gia (1)" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Chat (1)" }));
  expect(screen.getByText("Đã vào họp")).toBeInTheDocument();
  expect(fetch).toHaveBeenLastCalledWith("/api/extension/recording?sessionId=test-session&view=live",
    expect.objectContaining({ headers: { Authorization: "Bearer token" } }));
});

it("shows the observed HH:mm:ss per person, excluding gaps and leaving old data unknown", () => {
  const an = { id: "a", name: "An" };
  const binh = { id: "b", name: "Bình" };
  const observations = [0, 5000, 25_000, 30_000].map(at => ({
    id: `obs-${at}`, at: 1_700_000_000_000 + at, participants: [an], complete: true,
  }));
  const meeting = mockMeeting({ participants: [an, binh], attendanceObservations: observations });
  render(<AttendancePanel rows={summarizeParticipants(meeting)} totalComments={0} />);
  const rows = screen.getAllByRole("row");
  expect(within(rows[1]).getByText("00:00:10")).toBeInTheDocument();
  expect(within(rows[2]).getByText("Không có dữ liệu")).toBeInTheDocument();
});
