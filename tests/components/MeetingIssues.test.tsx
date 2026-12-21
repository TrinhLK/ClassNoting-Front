import React from "react";
import { expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { User } from "firebase/auth";
import MeetingNotifications from "@/app/components/MeetingNotifications";
import ReportIssue from "@/app/components/Meeting/ReportIssue";

const mock = vi.hoisted(() => ({ request: vi.fn(), getIdToken: vi.fn(), replace: vi.fn() }));
const user = { uid: "owner", getIdToken: mock.getIdToken } as unknown as User;
const id = "25e832f1-ae4d-47b9-82c6-45e6fa803b37";
vi.mock("@/app/context/AuthContext", () => ({ useAuth: () => ({ user }) }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/meeting/test-meeting",
  useSearchParams: () => new URLSearchParams(`reportError=${id}`),
  useRouter: () => ({ replace: mock.replace }),
}));
vi.mock("@/app/lib/meeting-issues-client", () => ({
  issueRequest: mock.request, localMeetingNotices: () => [], noticesChanged: "meeting-notices-changed",
}));

it("shows the saved failure and offers a report link with its reference", async () => {
  mock.request.mockResolvedValueOnce({ items: [{ id, meetingId: "test-meeting", meetingTitle: "CLC1", action: "full",
    message: "Nguồn họp vừa thay đổi.", code: "AI_SOURCE_CHANGED", createdAt: 1797811200000 }], nextCursor: null });
  render(<MeetingNotifications user={user} />);
  fireEvent.click(screen.getByRole("button", { name: "Thông báo" }));
  expect(await screen.findByText("Tóm tắt cuộc họp · CLC1")).toBeInTheDocument();
  expect(screen.getByText("Nguồn họp vừa thay đổi.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Báo lỗi" })).toHaveAttribute("href", `/meeting/test-meeting?reportError=${id}`);
});

it("submits the user's description and associated failure from the meeting", async () => {
  mock.request.mockResolvedValueOnce({ id: "receipt-1" });
  render(<ReportIssue meeting={{ id: "test-meeting", title: "CLC1", userId: "owner", status: "completed" }} />);
  fireEvent.change(screen.getByLabelText("Mô tả lỗi"), { target: { value: "Tóm tắt lại không thành công." } });
  fireEvent.click(screen.getByRole("button", { name: "Gửi báo lỗi" }));
  expect(await screen.findByText("Đã gửi báo cáo cho quản trị viên.")).toBeInTheDocument();
  const [, path, init] = mock.request.mock.lastCall!;
  expect(path).toBe("/api/meetings/test-meeting/report");
  expect(JSON.parse(init.body)).toMatchObject({ errorId: id, description: "Tóm tắt lại không thành công.", reportId: expect.any(String) });
});
