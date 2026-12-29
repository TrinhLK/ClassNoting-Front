import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useRecordingAllowance } from "@/app/hooks/useRecordingAllowance";
import type { RecordingAllowance } from "@/app/lib/minute-plan";

const auth = vi.hoisted(() => ({ user: { getIdToken: async () => "test" } }));
vi.mock("@/app/context/AuthContext", () => ({ useAuth: () => auth }));

const recording = { sessionId: "live-test", title: "Test", language: "vi" };
const allowed = (overrides: Partial<RecordingAllowance> = {}) => Response.json({
  freeMs: 600_000, paidMs: 0, usedMs: 0, unlimited: false, canUsePremium: true,
  serverTime: 10_000, stopAt: 610_000, leaseUntil: 100_000, ...overrides,
});
const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("warns near the limit and invokes Dừng & Lưu when the server-authorized recording ends", async () => {
  const stopAndSave = vi.fn();
  const warn = vi.fn();
  const fetch = vi.fn(async () => Response.json({
    freeMs: 15_000, paidMs: 0, usedMs: 1000, unlimited: false, canUsePremium: false,
    serverTime: 10_000, stopAt: 25_000, leaseUntil: 25_000,
  }));
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useRecordingAllowance(stopAndSave, warn));
  await act(async () => result.current.start(recording));
  expect(warn).toHaveBeenCalledOnce();
  expect(stopAndSave).not.toHaveBeenCalled();
  await advance(15_000);
  expect(stopAndSave).toHaveBeenCalledOnce();
});

it("keeps recording through a gateway outage and reopens the expired lease on reconnect", async () => {
  const stopAndSave = vi.fn();
  let online = false;
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body));
    if (action === "heartbeat" && !online) return new Response("temporarily unavailable", { status: 503 });
    if (action === "heartbeat") return allowed({ leaseUntil: null });
    return allowed();
  });
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useRecordingAllowance(stopAndSave, vi.fn()));
  await act(async () => result.current.start(recording));
  await advance(91_000);
  expect(stopAndSave).not.toHaveBeenCalled();
  expect(result.current.isReconnecting).toBe(true);
  expect(fetch.mock.calls.length).toBeGreaterThan(4);

  online = true;
  await act(async () => window.dispatchEvent(new Event("online")));
  const requests = fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)));
  expect(requests.slice(-2).map(request => request.action)).toEqual(["heartbeat", "start"]);
  expect(new Set(requests.map(request => request.leaseId)).size).toBe(1);
  expect(result.current.isReconnecting).toBe(false);
  expect(stopAndSave).not.toHaveBeenCalled();
});

it("still stops at the last confirmed balance deadline when renewal is unavailable", async () => {
  const stopAndSave = vi.fn();
  const fetch = vi.fn()
    .mockResolvedValueOnce(allowed({ freeMs: 105_000, stopAt: 115_000 }))
    .mockRejectedValue(new TypeError("Failed to fetch"));
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useRecordingAllowance(stopAndSave, vi.fn()));
  await act(async () => result.current.start(recording));
  await advance(104_999);
  expect(stopAndSave).not.toHaveBeenCalled();
  await advance(1);
  expect(stopAndSave).toHaveBeenCalledOnce();
});

it.each(["RECORDING_CLOSED", "RECORDING_IN_PROGRESS"])("keeps the local recording after a renewal returns %s", async code => {
  const stopAndSave = vi.fn();
  const fetch = vi.fn()
    .mockResolvedValueOnce(allowed())
    .mockImplementation(async () => Response.json({ error: "Không thể gia hạn phiên.", code }, { status: 409 }));
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useRecordingAllowance(stopAndSave, vi.fn()));
  await act(async () => result.current.start(recording));
  await advance(100_000);
  expect(result.current.isReconnecting).toBe(true);
  expect(stopAndSave).not.toHaveBeenCalled();
});

it("releases the lease after an in-flight recovery when the user stops recording", async () => {
  const actions: string[] = [];
  let finishRecovery!: (response: Response) => void;
  const recovery = new Promise<Response>(resolve => { finishRecovery = resolve; });
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body));
    actions.push(action);
    if (action === "heartbeat") return allowed({ leaseUntil: null });
    if (action === "start" && actions.length > 1) return recovery;
    return allowed();
  });
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useRecordingAllowance(vi.fn(), vi.fn()));
  await act(async () => result.current.start(recording));
  await advance(25_000);
  expect(actions).toEqual(["start", "heartbeat", "start"]);

  await act(async () => {
    const stopping = result.current.stop();
    expect(actions).toEqual(["start", "heartbeat", "start"]);
    finishRecovery(allowed());
    await stopping;
  });
  await advance(100_000);
  expect(actions).toEqual(["start", "heartbeat", "start", "stop"]);
});

it("releases the lease when the user stops before the first authorization returns", async () => {
  const actions: string[] = [];
  let authorize!: (response: Response) => void;
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body));
    actions.push(action);
    return action === "start" ? new Promise<Response>(resolve => { authorize = resolve; }) : allowed({ leaseUntil: null });
  });
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useRecordingAllowance(vi.fn(), vi.fn()));
  await act(async () => {
    const starting = result.current.start(recording);
    await Promise.resolve();
    const stopping = result.current.stop();
    await vi.waitFor(() => expect(actions).toEqual(["start"]));
    authorize(allowed());
    await Promise.all([starting, stopping]);
  });
  await advance(100_000);
  expect(actions).toEqual(["start", "stop"]);
});
