import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import QuickStartGuide from "@/app/components/Dashboard/QuickStartGuide";

beforeEach(() => localStorage.clear());

it("opens on the first visit and remembers collapsing it for that account", () => {
  const props = { onRecord: vi.fn(), onViewMeetings: vi.fn() };
  const firstVisit = render(<QuickStartGuide userId="first-user" {...props} />);
  const toggle = () => screen.getByRole("button", { name: "Hướng dẫn sử dụng" });

  expect(toggle()).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("img", { name: "Nút mic tròn màu đỏ trên màn hình ghi âm" })).toBeVisible();
  fireEvent.click(toggle());
  expect(toggle()).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("button", { name: "Mở cấu hình ghi âm" })).not.toBeInTheDocument();
  firstVisit.unmount();

  const returnVisit = render(<QuickStartGuide userId="first-user" {...props} />);
  expect(toggle()).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(toggle());
  expect(toggle()).toHaveAttribute("aria-expanded", "true");
  returnVisit.unmount();

  render(<QuickStartGuide userId="different-user" {...props} />);
  expect(toggle()).toHaveAttribute("aria-expanded", "true");
});

it("illustrates the online recording steps and hands the action to the dashboard", () => {
  const onRecord = vi.fn();
  const onViewMeetings = vi.fn();
  const visit = render(<QuickStartGuide userId="user" onRecord={onRecord} onViewMeetings={onViewMeetings} />);

  const guide = screen.getByRole("button", { name: "Hướng dẫn sử dụng" });
  expect(screen.getByRole("list", { name: "Các bước: Họp trực tiếp" })).toBeVisible();
  const online = screen.getByRole("button", { name: "Họp online" });
  fireEvent.click(online);
  expect(online).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("Thu âm Tab")).toBeVisible();
  expect(screen.getByRole("img", { name: /Share with tab audio/ })).toBeVisible();
  expect(onRecord).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Mở cấu hình ghi âm" }));
  expect(onRecord).toHaveBeenCalledTimes(1);
  expect(onViewMeetings).not.toHaveBeenCalled();
  expect(guide).toHaveAttribute("aria-expanded", "false");
  expect(guide).toHaveFocus();

  fireEvent.click(guide);
  expect(online).toHaveAttribute("aria-pressed", "true");
  visit.unmount();
  render(<QuickStartGuide userId="user" onRecord={onRecord} onViewMeetings={onViewMeetings} />);
  expect(screen.getByRole("button", { name: "Hướng dẫn sử dụng" })).toHaveAttribute("aria-expanded", "false");
});

it("shows the minutes instructions and takes the user back to the meeting list", () => {
  const onViewMeetings = vi.fn();
  render(<QuickStartGuide userId="user" onRecord={vi.fn()} onViewMeetings={onViewMeetings} />);

  fireEvent.click(screen.getByRole("button", { name: "Tạo biên bản" }));
  expect(screen.getByText("Tóm tắt lại")).toBeVisible();
  expect(screen.getByRole("img", { name: /Nút cam Sử dụng mẫu này/ })).toBeVisible();
  expect(screen.getByText(/tổng số dư ít nhất 10 phút/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Xem cuộc họp của tôi" }));
  expect(onViewMeetings).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Hướng dẫn sử dụng" })).toHaveAttribute("aria-expanded", "false");
});
