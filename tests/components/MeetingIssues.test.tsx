import React from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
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
  issueRequest: mock.request, localMeetingNotices: () => [], readLocalMeetingNotices: () => [], noticesChanged: "meeting-notices-changed",
}));

const secondId = "e7110d4d-3b73-4b03-aa76-65805a4fa310";
const thirdId = "a7277f75-e5fc-49f2-bd2a-937bd9d801ec";
const notices = [
  { id, meetingTitle: "CLC1" }, { id: secondId, meetingTitle: "CLC2" }, { id: thirdId, meetingTitle: "CLC3" },
].map(item => ({ ...item, meetingId: "test-meeting", action: "full", message: "Nguồn họp vừa thay đổi.",
  code: "AI_SOURCE_CHANGED", createdAt: 1797811200000 }));

// The bell checks once when it appears, then loads again when it is opened.
const nothing = { items: [], nextCursor: null, readThrough: 0 };
beforeEach(() => { mock.request.mockReset(); });

it("opens a notification, marks it read, and shows its guidance and reporting", async () => {
  mock.request.mockResolvedValueOnce(nothing).mockResolvedValueOnce({ items: [notices[0]], nextCursor: null, readThrough: 0 })
    .mockResolvedValueOnce({ readAt: notices[0].createdAt + 1 });
  render(<MeetingNotifications user={user} />);
  fireEvent.click(screen.getByRole("button", { name: "Thông báo" }));
  const first = await screen.findByRole("button", { name: /Tóm tắt cuộc họp · CLC1.*Chưa đọc/ });
  expect(screen.queryByText("Nguồn họp vừa thay đổi.")).toBeNull();
  expect(screen.queryByRole("link", { name: "Báo lỗi" })).toBeNull();
  fireEvent.click(first);
  expect(screen.getByText("Nguồn họp vừa thay đổi.")).toBeInTheDocument();
  expect(screen.getByText("Gợi ý xử lý")).toBeInTheDocument();
  expect(screen.getByText(/Chờ mọi thao tác sửa transcript/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Báo lỗi" })).toHaveAttribute("href", `/meeting/test-meeting?reportError=${id}`);
  expect(await screen.findByText(/ · Đã đọc/)).toBeInTheDocument();
  expect(screen.queryByLabelText("Có thông báo chưa đọc")).toBeNull();
  expect(mock.request).toHaveBeenLastCalledWith(user, "/api/notifications", {
    method: "PATCH", body: JSON.stringify({ ids: [id] }),
  });
  fireEvent.click(screen.getByRole("button", { name: "Quay lại danh sách thông báo" }));
  expect(screen.queryByText("Gợi ý xử lý")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Tóm tắt cuộc họp · CLC1.*Đã đọc/ }));
  expect(mock.request).toHaveBeenCalledTimes(3);
});

it("marks a second notification opened while the first read update is pending", async () => {
  let finishFirst!: (value: { readAt: number }) => void;
  const readAt = notices[0].createdAt + 1;
  mock.request.mockResolvedValueOnce(nothing).mockResolvedValueOnce({ items: notices, nextCursor: null, readThrough: 0 })
    .mockReturnValueOnce(new Promise(resolve => { finishFirst = resolve; }))
    .mockResolvedValueOnce({ readAt });
  render(<MeetingNotifications user={user} />);
  fireEvent.click(screen.getByRole("button", { name: "Thông báo" }));
  fireEvent.click(await screen.findByRole("button", { name: /Tóm tắt cuộc họp · CLC1.*Chưa đọc/ }));
  fireEvent.click(screen.getByRole("button", { name: "Quay lại danh sách thông báo" }));
  fireEvent.click(screen.getByRole("button", { name: /Tóm tắt cuộc họp · CLC2.*Chưa đọc/ }));
  finishFirst({ readAt });
  expect(await screen.findByText(/ · Đã đọc/)).toBeInTheDocument();
  expect(mock.request.mock.calls.slice(2).map(([, , init]) => JSON.parse(init.body))).toEqual([
    { ids: [id] }, { ids: [secondId] },
  ]);
});

it("marks one, several, and all notifications, including history outside the loaded page", async () => {
  const readAt = 1797811200001;
  mock.request.mockResolvedValueOnce(nothing).mockResolvedValueOnce({ items: notices, nextCursor: thirdId, readThrough: 0 })
    .mockResolvedValueOnce({ readAt }).mockResolvedValueOnce({ readAt }).mockResolvedValueOnce({ readThrough: readAt });
  render(<MeetingNotifications user={user} />);
  fireEvent.click(screen.getByRole("button", { name: "Thông báo" }));
  fireEvent.click(await screen.findByRole("button", { name: "Đánh dấu đã đọc Tóm tắt cuộc họp · CLC1" }));
  expect(await screen.findByText(/ · Đã đọc/)).toBeInTheDocument();
  expect(screen.getAllByText(/ · Chưa đọc/)).toHaveLength(2);
  fireEvent.click(screen.getByRole("checkbox", { name: "Chọn thông báo Tóm tắt cuộc họp · CLC2" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Chọn thông báo Tóm tắt cuộc họp · CLC3" }));
  fireEvent.click(screen.getByRole("button", { name: "Đánh dấu đã đọc (2)" }));
  await screen.findByRole("button", { name: /Tóm tắt cuộc họp · CLC3.*Đã đọc/ });
  fireEvent.click(screen.getByRole("button", { name: "Đánh dấu tất cả đã đọc" }));
  const updates = mock.request.mock.calls.filter(([, , init]) => init?.method === "PATCH");
  expect(updates.map(([, , init]) => JSON.parse(init.body))).toEqual([{ ids: [id] }, { ids: [secondId, thirdId] }, { all: true }]);
  expect(within(screen.getByRole("region", { name: "Thông báo" })).queryAllByText(/ · Chưa đọc/)).toHaveLength(0);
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

it("lights the bell for a report that finished while away and links straight to the meeting", async () => {
  const done = { ...notices[0], code: "SUMMARY_COMPLETED", message: "Biên bản đã sẵn sàng." };
  mock.request.mockResolvedValue({ items: [done], nextCursor: null, readThrough: 0 });
  render(<MeetingNotifications user={user} />);
  expect(await screen.findByLabelText("Có thông báo chưa đọc")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Thông báo" }));
  expect(await screen.findByRole("link", { name: /Đã tóm tắt xong · CLC1/ })).toHaveAttribute("href", "/meeting/test-meeting");
  expect(screen.queryByText("Gợi ý xử lý")).toBeNull();
});

it("lists a finished report on the first click, even while the server is still answering", async () => {
  mock.request.mockResolvedValueOnce({ ...nothing, items: [notices[1]] });
  render(<MeetingNotifications user={user} />);
  await screen.findByLabelText("Có thông báo chưa đọc");
  mock.request.mockReturnValue(new Promise(() => {}));
  const done = { ...notices[0], code: "SUMMARY_COMPLETED", createdAt: notices[0].createdAt + 1 };
  act(() => { window.dispatchEvent(new CustomEvent("meeting-notices-changed", { detail: done })); });
  fireEvent.click(screen.getByRole("button", { name: "Thông báo" }));
  expect(screen.getByRole("link", { name: /Đã tóm tắt xong · CLC1/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Tóm tắt cuộc họp · CLC2.*Chưa đọc/ })).toBeInTheDocument();
});

it("keeps a load that finishes after the bell was clicked again", async () => {
  let finish!: (value: unknown) => void;
  mock.request.mockResolvedValueOnce(nothing)
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockReturnValue(new Promise(() => {}));
  render(<MeetingNotifications user={user} />);
  const bell = screen.getByRole("button", { name: "Thông báo" });
  for (let click = 0; click < 3; click++) fireEvent.click(bell);
  finish({ ...nothing, items: [notices[0]] });
  expect(await screen.findByRole("button", { name: /Tóm tắt cuộc họp · CLC1.*Chưa đọc/ })).toBeInTheDocument();
});
