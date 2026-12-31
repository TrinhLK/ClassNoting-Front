"use client";

import { useEffect, useSyncExternalStore } from "react";
import { useAuth } from "../context/AuthContext";
import { minuteRequest } from "../lib/minute-client";
import type { MinuteBalance, TokenUsage } from "../lib/minute-plan";

type AccountUsage = { balance: MinuteBalance; tokens?: TokenUsage | null };
type Entry = AccountUsage & { uid: string };

// One copy per account, shared by every screen: opening a meeting from the dashboard shows the
// known balance at once, and a refresh on one screen updates the others.
let latest: Entry | null = null;
let inFlight: { uid: string; result: Promise<void> } | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function rememberAccountUsage(uid: string, { balance, tokens }: AccountUsage) {
  latest = { uid, balance, tokens };
  listeners.forEach((listener) => listener());
}

export function refreshAccountUsage(uid: string) {
  if (inFlight?.uid === uid) return inFlight.result;
  const current = {
    uid,
    result: minuteRequest<AccountUsage>("/api/minutes")
      .then(
        (usage) => rememberAccountUsage(uid, usage),
        () => {
          // Keep the last known numbers.
        },
      )
      .finally(() => {
        if (inFlight === current) inFlight = null;
      }),
  };
  inFlight = current;
  return current.result;
}

/** Minutes used and left, and AI tokens used, for the signed-in account. */
export function useAccountUsage() {
  const { user } = useAuth();
  const uid = user?.uid;
  const entry = useSyncExternalStore(
    subscribe,
    () => latest,
    () => null,
  );
  useEffect(() => {
    if (!uid) return;
    const load = () => {
      void refreshAccountUsage(uid);
    };
    load();
    window.addEventListener("focus", load);
    return () => {
      window.removeEventListener("focus", load);
    };
  }, [uid]);
  return entry && entry.uid === uid ? entry : null;
}

export function useMinuteBalance() {
  return useAccountUsage()?.balance ?? null;
}
