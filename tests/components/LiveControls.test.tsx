import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import Controls from "@/app/components/Live/Controls";

it("disables the button and says what it is doing until audio is recording", () => {
  const toggle = vi.fn();
  const props = {
    volume: 0, captureSystemAudio: false, canToggleSystemAudio: true,
    onToggleRecord: toggle, onToggleCaptureSystemAudio: vi.fn(),
  };
  const view = render(<Controls {...props} isListening={false} startPhase="mic" />);
  const starting = screen.getByRole("button", { name: "Đang bật micro…" });
  expect(starting).toBeDisabled();
  fireEvent.click(starting);
  expect(toggle).not.toHaveBeenCalled();

  view.rerender(<Controls {...props} isListening startPhase="confirm" />);
  expect(screen.getByRole("status")).toHaveTextContent("Đang ghi âm");
  expect(screen.getByRole("button", { name: "Tạm dừng ghi âm" })).toBeEnabled();
});
