"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { LOW_BALANCE_MS } from "../lib/minute-plan";
import type { RecordingAllowance } from "../lib/minute-plan";

type Recording = { sessionId: string; extensionSessionId?: string; title: string; language: string };
type RecordingRun = Recording & { leaseId: string; renewal?: Promise<void>; renew?: () => void };

const HEARTBEAT_MS = 25_000;
const RETRY_MS = 5_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

class RecordingRequestError extends Error {
  constructor(public code: string | undefined, message: string) {
    super(message);
  }
}

export function useRecordingAllowance(onExhausted: () => void, onLowBalance: () => void) {
  const { user } = useAuth();
  const [allowance, setAllowance] = useState<RecordingAllowance | null>(null);
  const [isReconnecting, setIsReconnecting] = useState(false);
  const active = useRef<RecordingRun | null>(null);
  const stopInFlight = useRef<Promise<void> | null>(null);
  const cutoff = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heartbeat = useRef<ReturnType<typeof setTimeout> | null>(null);
  const warningShown = useRef(false);
  const callbacks = useRef({ onExhausted, onLowBalance });
  callbacks.current = { onExhausted, onLowBalance };

  const request = useCallback(async (action: "start" | "heartbeat" | "stop", { sessionId, extensionSessionId, title, language, leaseId }: RecordingRun) => {
    const token = await user?.getIdToken();
    if (!token) throw new Error("Vui lòng đăng nhập để ghi âm.");
    const res = await fetch("/api/minutes/recording", {
      method: "POST", cache: "no-store", keepalive: action === "stop",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId, extensionSessionId, title, language, leaseId, action }),
      signal: AbortSignal.timeout(12_000),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) throw new RecordingRequestError(data?.code, data?.error || "Không kiểm tra được số phút ghi âm.");
    if (!Number.isFinite(data.serverTime) || (data.stopAt !== null && !Number.isFinite(data.stopAt))
      || (data.leaseUntil !== null && !Number.isFinite(data.leaseUntil))) {
      throw new Error("Phản hồi xác nhận hạn mức không hợp lệ.");
    }
    return data as RecordingAllowance;
  }, [user]);

  const clearTimers = useCallback(() => {
    if (cutoff.current !== null) clearTimeout(cutoff.current);
    if (heartbeat.current !== null) clearTimeout(heartbeat.current);
    cutoff.current = heartbeat.current = null;
  }, []);

  const stop = useCallback(() => {
    clearTimers();
    const run = active.current;
    active.current = null;
    if (!run) return stopInFlight.current ?? Promise.resolve();
    setIsReconnecting(false);

    // A renewal can reopen an expired lease. Release it after it finishes.
    const closing = Promise.resolve(run.renewal).then(() => request("stop", run)).then(data => {
      if (!active.current) setAllowance(data);
    }, () => { /* An unreachable server stops charging at the last lease deadline. */ });
    stopInFlight.current = closing;
    void closing.finally(() => {
      if (stopInFlight.current === closing) stopInFlight.current = null;
    });
    return closing;
  }, [clearTimers, request]);

  const start = useCallback(async (recording: Recording) => {
    await stopInFlight.current;
    const run: RecordingRun = { ...recording, leaseId: crypto.randomUUID() };
    const startedAt = performance.now();
    // Recording may already be running: stop() during this request must wait for it, then release the lease.
    active.current = run;
    const opening = request("start", run);
    run.renewal = opening.then(() => {}, () => {});
    let initial: RecordingAllowance;
    try {
      initial = await opening;
    } catch (error) {
      if (active.current === run) active.current = null;
      throw error;
    }
    run.renewal = undefined;
    if (active.current !== run) return;
    clearTimers();
    setIsReconnecting(false);

    const finish = () => {
      if (active.current !== run) return;
      void stop();
      callbacks.current.onExhausted();
    };

    const apply = (data: RecordingAllowance, requestStarted: number) => {
      if (active.current !== run) return;
      setAllowance(data);
      setIsReconnecting(false);
      if (cutoff.current !== null) clearTimeout(cutoff.current);
      cutoff.current = null;
      const remaining = data.freeMs + data.paidMs;
      if (!data.unlimited && remaining > 0 && remaining <= LOW_BALANCE_MS && !warningShown.current) {
        warningShown.current = true;
        callbacks.current.onLowBalance();
      }
      if (remaining > LOW_BALANCE_MS || data.unlimited) warningShown.current = false;
      if (!data.unlimited && remaining <= 0) return finish();
      // The balance deadline still applies during an outage. Lease expiry only affects renewal.
      if (data.stopAt !== null) {
        const deadline = requestStarted + data.stopAt - data.serverTime;
        const checkBalance = () => {
          const delay = deadline - performance.now();
          if (delay <= 0) finish();
          else cutoff.current = setTimeout(checkBalance, Math.min(delay, MAX_TIMEOUT_MS));
        };
        cutoff.current = setTimeout(checkBalance, Math.max(0, Math.min(deadline - performance.now(), MAX_TIMEOUT_MS)));
      }
    };

    const renew = async () => {
      let nextDelay = HEARTBEAT_MS;
      try {
        let requestedAt = performance.now();
        let data = await request("heartbeat", run);
        if (active.current !== run) return;
        if (data.leaseUntil === null && (data.unlimited || data.freeMs + data.paidMs > 0)) {
          requestedAt = performance.now();
          data = await request("start", run);
        }
        apply(data, requestedAt);
      } catch (error) {
        if (active.current !== run) return;
        if (error instanceof RecordingRequestError && error.code === "RECORDING_MINUTES_EXHAUSTED") return finish();
        setIsReconnecting(true);
        nextDelay = RETRY_MS;
      } finally {
        run.renewal = undefined;
        if (active.current === run) heartbeat.current = setTimeout(scheduleRenewal, nextDelay);
      }
    };
    const scheduleRenewal = () => {
      if (active.current !== run || run.renewal) return;
      if (heartbeat.current !== null) clearTimeout(heartbeat.current);
      run.renewal = renew();
    };
    run.renew = scheduleRenewal;
    apply(initial, startedAt);
    if (active.current === run) heartbeat.current = setTimeout(scheduleRenewal, HEARTBEAT_MS);
  }, [clearTimers, request, stop]);

  useEffect(() => {
    const renewOnReconnect = () => active.current?.renew?.();
    window.addEventListener("online", renewOnReconnect);
    return () => {
      window.removeEventListener("online", renewOnReconnect);
      void stop();
    };
  }, [stop]);
  return { allowance, isReconnecting, start, stop };
}
