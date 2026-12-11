"use client";

import { useEffect, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { minuteRequest } from "../lib/minute-client";
import type { MinuteBalance } from "../lib/minute-plan";

export function useMinuteBalance() {
  const { user } = useAuth();
  const uid = user?.uid;
  const [result, setResult] = useState<{ uid: string; balance: MinuteBalance } | null>(null);
  useEffect(() => {
    if (!uid) return;
    let active = true;
    const load = () => {
      void minuteRequest<{ balance: MinuteBalance }>("/api/minutes").then(({ balance }) => {
        if (active) setResult({ uid, balance });
      }, () => { if (active) setResult(null); });
    };
    load();
    window.addEventListener("focus", load);
    return () => { active = false; window.removeEventListener("focus", load); };
  }, [uid]);
  return result?.uid === uid ? result?.balance ?? null : null;
}
