"use client";

import { useEffect, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { minuteRequest } from "../lib/minute-client";
import type { MinuteBalance } from "../lib/minute-plan";

type Entry = { uid: string; balance: MinuteBalance };

// One balance per account, shared by every screen: opening a meeting from the dashboard
// shows the known balance at once instead of asking the server again.
let latest: Entry | null = null;
let inFlight: { uid: string; result: Promise<Entry> } | null = null;

function requestBalance(uid: string) {
  if (inFlight?.uid === uid) return inFlight.result;
  const result = minuteRequest<{ balance: MinuteBalance }>("/api/minutes").then(({ balance }) => {
    const entry = { uid, balance };
    latest = entry;
    return entry;
  });
  const current = { uid, result };
  inFlight = current;
  const done = () => {
    if (inFlight === current) inFlight = null;
  };
  void result.then(done, done);
  return result;
}

export function useMinuteBalance() {
  const { user } = useAuth();
  const uid = user?.uid;
  const [result, setResult] = useState<Entry | null>(() => (latest?.uid === uid ? latest : null));
  useEffect(() => {
    if (!uid) return;
    let active = true;
    const load = () => {
      void requestBalance(uid).then(
        (entry) => {
          if (active) setResult(entry);
        },
        () => {
          if (active) setResult(null);
        },
      );
    };
    load();
    window.addEventListener("focus", load);
    return () => {
      active = false;
      window.removeEventListener("focus", load);
    };
  }, [uid]);
  const known = result?.uid === uid ? result : latest?.uid === uid ? latest : null;
  return known?.balance ?? null;
}
