import { act, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ request: vi.fn(), user: { uid: "alice" } }));
vi.mock("@/app/context/AuthContext", () => ({ useAuth: () => ({ user: state.user }) }));
vi.mock("@/app/lib/minute-client", () => ({ minuteRequest: state.request }));
vi.mock("next/navigation", () => ({ usePathname: () => "/" }));

import UsageSummary from "@/app/components/UsageSummary";
import { rememberAccountUsage } from "@/app/hooks/useMinuteBalance";

const balance = { freeMs: 30 * 60_000, paidMs: 90 * 60_000, usedMs: 570 * 60_000, unlimited: false, canUsePremium: true };

beforeEach(() => {
  state.request.mockReset().mockResolvedValue({ balance, tokens: { inputTokens: 12_000, outputTokens: 345 } });
});

it("shows minutes used, minutes left and tokens, and follows refreshes made elsewhere", async () => {
  state.user = { uid: "alice" };
  render(<UsageSummary collapsed={false} />);
  expect(await screen.findByText("570 phút")).toBeInTheDocument();
  expect(screen.getByText("120 phút")).toBeInTheDocument();
  expect(screen.getByText("12.345")).toBeInTheDocument();
  expect(screen.getByRole("link")).toHaveAttribute("href", "/settings#minutes");
  expect(state.request).toHaveBeenCalledTimes(1);
  act(() => rememberAccountUsage("alice", { balance: { ...balance, unlimited: true }, tokens: null }));
  expect(screen.getByText("Không giới hạn")).toBeInTheDocument();
  expect(screen.queryByText("Token AI")).not.toBeInTheDocument();
});

it("never shows the numbers of the previous account", async () => {
  state.request.mockReturnValue(new Promise(() => {}));
  act(() => rememberAccountUsage("alice", { balance }));
  state.user = { uid: "bob" };
  const { container } = render(<UsageSummary collapsed={false} />);
  expect(container).toBeEmptyDOMElement();
});
