"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import Button from "./Button";

export default function Pagination({ label, page, pageCount, hasNext, disabled, onChange }: {
  label: string;
  page: number;
  pageCount?: number;
  hasNext?: boolean;
  disabled?: boolean;
  onChange: (page: number) => void;
}) {
  const next = hasNext ?? (pageCount !== undefined && page + 1 < pageCount);
  if (!page && !next) return null;
  return (
    <nav aria-label={`Phân trang ${label}`} className="my-3 flex flex-wrap items-center justify-center gap-2 text-sm text-slate-600">
      <Button type="button" size="sm" variant="outline" disabled={disabled || page === 0}
        leftIcon={<ChevronLeft className="size-4" />} onClick={() => onChange(page - 1)}>Trang trước</Button>
      <span aria-live="polite" className="min-w-16 text-center tabular-nums">Trang {page + 1}{pageCount === undefined ? "" : `/${pageCount}`}</span>
      <Button type="button" size="sm" variant="outline" disabled={disabled || !next}
        rightIcon={<ChevronRight className="size-4" />} onClick={() => onChange(page + 1)}>Trang sau</Button>
    </nav>
  );
}
