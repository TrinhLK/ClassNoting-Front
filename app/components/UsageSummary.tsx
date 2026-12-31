"use client";

import { useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Gauge } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { refreshAccountUsage, useAccountUsage } from "../hooks/useMinuteBalance";
import { cn } from "../lib/cn";
import { formatMinutes, LOW_BALANCE_MS } from "../lib/minute-plan";
import Tooltip from "./ui/Tooltip";

/** Minutes used, minutes left and AI tokens used, always visible in the sidebar. */
export default function UsageSummary({
  collapsed,
  onNavigate,
}: {
  collapsed: boolean;
  onNavigate?: () => void;
}) {
  const uid = useAuth().user?.uid;
  const pathname = usePathname();
  const usage = useAccountUsage();

  // The sidebar stays mounted, so pick up a finished recording or summary on the next page.
  useEffect(() => {
    if (uid) void refreshAccountUsage(uid);
  }, [uid, pathname]);

  if (!usage) return null;
  const { balance, tokens } = usage;
  const leftMs = balance.freeMs + balance.paidMs;
  const low = !balance.unlimited && leftMs <= LOW_BALANCE_MS;
  const left = balance.unlimited ? "Không giới hạn" : `${formatMinutes(leftMs)} phút`;
  const rows = [
    { label: "Đã dùng", value: `${formatMinutes(balance.usedMs)} phút` },
    { label: "Còn lại", value: left, low },
    ...(tokens
      ? [
          {
            label: "Token AI",
            value: (tokens.inputTokens + tokens.outputTokens).toLocaleString("vi-VN"),
          },
        ]
      : []),
  ];

  if (collapsed) {
    return (
      <Tooltip content={`Còn lại: ${left}`} side="right">
        <Link
          href="/settings#minutes"
          onClick={onNavigate}
          aria-label={rows.map((row) => `${row.label}: ${row.value}`).join(", ")}
          className={cn(
            "flex w-full items-center justify-center rounded-lg p-2 transition-colors hover:bg-slate-50",
            low ? "text-amber-700" : "text-slate-500",
          )}
        >
          <Gauge className="h-4 w-4" />
        </Link>
      </Tooltip>
    );
  }
  return (
    <Link
      href="/settings#minutes"
      onClick={onNavigate}
      className="block rounded-lg bg-slate-50 px-3 py-2 text-xs transition-colors hover:bg-slate-100"
    >
      <dl className="space-y-1">
        {rows.map((row) => (
          <div key={row.label} className="flex justify-between gap-2">
            <dt className="text-slate-500">{row.label}</dt>
            <dd className={cn("font-semibold", row.low ? "text-amber-700" : "text-slate-800")}>
              {row.value}
            </dd>
          </div>
        ))}
      </dl>
    </Link>
  );
}
