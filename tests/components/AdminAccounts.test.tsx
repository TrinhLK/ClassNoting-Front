import React from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AdminAccountsPage from "@/app/(dashboard)/admin/page";
import { clearAdminAccounts, prefetchAdminAccounts, readAdminAccounts } from "@/app/lib/admin-accounts-cache";
import { SYSTEM_ADMIN_EMAIL, SYSTEM_ADMIN_UID } from "@/app/lib/admin-identity";

const state = vi.hoisted(() => ({ user: null as any }));
vi.mock("@/app/context/AuthContext", () => ({ useAuth: () => ({ user: state.user }) }));
vi.mock("@/app/context/GlobalUIProvider", () => ({ useGlobalUI: () => ({ confirm: vi.fn() }) }));
const fetchMock = vi.fn();
const minutes = { usedMs: 180_000, freeMs: 35_820_000, paidMs: 0, canUsePremium: false, unlimited: false };
const normal = { uid: "normal", email: "normal@example.com", displayName: "Người Dùng", disabled: false,
  emailVerified: true, isAdmin: false, createdAt: Date.now(), lastSignInAt: Date.now(), lastSeenAt: Date.now(),
  hasPersonalKey: false, minutes, pendingReference: null };
const root = { ...normal, uid: SYSTEM_ADMIN_UID, email: SYSTEM_ADMIN_EMAIL, displayName: "Quản trị", isAdmin: true,
  minutes: { ...minutes, unlimited: true, canUsePremium: true } };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
beforeEach(() => {
  clearAdminAccounts();
  state.user = { uid: SYSTEM_ADMIN_UID, email: SYSTEM_ADMIN_EMAIL, emailVerified: true, getIdToken: async () => "root-id-token" };
  fetchMock.mockReset().mockImplementation(async () => json({ accounts: [root, normal], nextCursor: null, generatedAt: Date.now() }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());
const selectNormal = async () => {
  await screen.findByText("Người Dùng");
  await userEvent.click(within(screen.getByRole("row", { name: /Người Dùng/ })).getByRole("button", { name: "Điều chỉnh" }));
};
it("shows used and remaining time in the list and the account details", async () => {
  fetchMock.mockResolvedValueOnce(json({
    accounts: [root, { ...normal, historicalRecordingMs: 120_000, minutes: { ...minutes, usedMs: 45_000, freeMs: 35_955_000, paidMs: 1_000 } }],
    nextCursor: null,
  }));
  render(<AdminAccountsPage />);
  await selectNormal();
  expect(screen.getByRole("columnheader", { name: "Số phút đã sử dụng" })).toBeInTheDocument();
  expect(screen.getByRole("columnheader", { name: "Số phút còn lại" })).toBeInTheDocument();
  const row = within(screen.getByRole("row", { name: /Người Dùng/ }));
  expect(row.getByText("2 phút 45 giây")).toBeInTheDocument();
  expect(row.getByText("599 phút 16 giây")).toBeInTheDocument();
  expect(screen.getByText("Phút mua còn lại").nextElementSibling).toHaveTextContent("0 phút 1 giây");
  expect(screen.getByText("Ghi âm trước hạn mức").nextElementSibling).toHaveTextContent("2 phút");
  expect(screen.getByText("Ghi nhận theo hạn mức").nextElementSibling).toHaveTextContent("0 phút 45 giây");
  expect(screen.getAllByText("599 phút 16 giây")).toHaveLength(2);
  expect(within(screen.getByRole("row", { name: /Quản trị hệ thống/ })).getByText("Không giới hạn")).toBeInTheDocument();
});
it("does not fetch admin data for an ordinary account, even with the root email", async () => {
  state.user = { ...state.user, uid: "normal" };
  render(<AdminAccountsPage />); await act(async () => {});
  expect(screen.getByText("Không có quyền quản trị")).toBeTruthy(); expect(fetchMock).not.toHaveBeenCalled();
});
it("sends authenticated grants and keeps existing usage visible", async () => {
  render(<AdminAccountsPage />); await selectNormal();
  fetchMock.mockResolvedValueOnce(json({ uid: "normal", minutes: {...minutes, paidMs: 180_000_000} }));
  fireEvent.change(screen.getByLabelText("Cấp thủ công gói 600 phút"), { target: { value: "5" } });
  await userEvent.click(screen.getByRole("button", { name: "Cộng gói" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Đã cộng 3.000 phút");
  const [, options] = fetchMock.mock.calls.at(-1)!;
  expect(new Headers(options.headers).get("Authorization")).toBe("Bearer root-id-token");
  expect(JSON.parse(options.body)).toEqual({ action: "grant", packs: 5, operationId: expect.any(String) });
  const row = screen.getByRole("row", { name: /Người Dùng/ });
  expect(within(row).getByText("3.597 phút")).toBeTruthy(); expect(within(row).getByText("3 phút")).toBeTruthy();
  expect(screen.getByText("Số phút còn lại", { selector: "dt" }).nextElementSibling).toHaveTextContent("3.597 phút");
});
it("requires an explicit save for unlimited mode", async () => {
  render(<AdminAccountsPage />); await selectNormal();
  expect(screen.getByRole("button", { name: "Lưu chế độ" })).toBeDisabled();
  await userEvent.click(screen.getByRole("switch", { name: "Không giới hạn phút" }));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  fetchMock.mockResolvedValueOnce(json({ uid: "normal", minutes: {...minutes, unlimited: true, canUsePremium: true} }));
  await userEvent.click(screen.getByRole("button", { name: "Lưu chế độ" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Đã bật không giới hạn");
  expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body)).toEqual({ action: "unlimited", unlimited: true });
});
it("prevents duplicate grants while a request is pending", async () => {
  render(<AdminAccountsPage />); await selectNormal();
  let resolve!: (value: Response) => void;
  fetchMock.mockImplementationOnce(() => new Promise<Response>(done => { resolve = done; }));
  const button = screen.getByRole("button", { name: "Cộng gói" });
  await act(async () => { fireEvent.click(button); fireEvent.click(button); });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  await act(async () => resolve(json({ uid: "normal", minutes: {...minutes, paidMs: 36_000_000} })));
  expect(await screen.findByRole("status")).toHaveTextContent("Đã cộng 600 phút");
});
it("surfaces server denial without displaying account rows", async () => {
  fetchMock.mockResolvedValueOnce(json({ error: "Không có quyền quản trị." }, 403));
  render(<AdminAccountsPage />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Không có quyền quản trị.");
  expect(screen.queryByText("normal@example.com")).toBeNull();
});

it("paints prefetched data on the first render and refreshes it in the background", async () => {
  prefetchAdminAccounts(state.user);
  await vi.waitFor(() => expect(readAdminAccounts(SYSTEM_ADMIN_UID)).toBeTruthy());
  let resolve!: (value: Response) => void;
  fetchMock.mockImplementationOnce(() => new Promise<Response>(done => { resolve = done; }));
  render(<AdminAccountsPage />);
  expect(screen.getByText("Người Dùng")).toBeInTheDocument();
  expect(screen.getByText("Tài khoản trên trang").previousElementSibling).toHaveTextContent("2");
  await selectNormal();
  await act(async () => resolve(json({ accounts: [root, { ...normal, displayName: "Tên Mới" }], nextCursor: null })));
  expect(screen.getAllByText("Tên Mới")).toHaveLength(2);
  expect(screen.getByRole("heading", { name: "Điều chỉnh hạn mức" })).toBeInTheDocument();
});
it("does not let a background refresh undo a grant", async () => {
  prefetchAdminAccounts(state.user);
  await vi.waitFor(() => expect(readAdminAccounts(SYSTEM_ADMIN_UID)).toBeTruthy());
  let resolve!: (value: Response) => void;
  fetchMock.mockImplementationOnce(() => new Promise<Response>(done => { resolve = done; }));
  render(<AdminAccountsPage />); await selectNormal();
  fetchMock.mockResolvedValueOnce(json({ uid: "normal", minutes: { ...minutes, paidMs: 36_000_000 } }));
  await userEvent.click(screen.getByRole("button", { name: "Cộng gói" }));
  await screen.findByText("Đã cộng 600 phút.");
  await act(async () => resolve(json({ accounts: [root, normal], nextCursor: null })));
  expect(within(screen.getByRole("row", { name: /Người Dùng/ })).getByText("1.197 phút")).toBeInTheDocument();
  expect(readAdminAccounts(SYSTEM_ADMIN_UID)!.accounts[1].minutes.paidMs).toBe(36_000_000);
});
it("drops the stored list when the server denies the account", async () => {
  prefetchAdminAccounts(state.user);
  await vi.waitFor(() => expect(readAdminAccounts(SYSTEM_ADMIN_UID)).toBeTruthy());
  fetchMock.mockResolvedValueOnce(json({ error: "Không có quyền quản trị." }, 403));
  render(<AdminAccountsPage />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Không có quyền quản trị.");
  expect(screen.queryByText("normal@example.com")).toBeNull();
  expect(sessionStorage.length).toBe(0);
});
it("never prefetches for an ordinary account", () => {
  prefetchAdminAccounts({ ...state.user, uid: "normal" });
  expect(fetchMock).not.toHaveBeenCalled();
});
