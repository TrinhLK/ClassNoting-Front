"use client";

import { useMemo, useState } from "react";

export function usePagination<T>(items: readonly T[], pageSize = 20, startAtEnd = false) {
  const [requestedPage, setPage] = useState<number | null>(null);
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
  const page = Math.min(requestedPage ?? (startAtEnd ? pageCount - 1 : 0), pageCount - 1);
  if (requestedPage !== null && page !== requestedPage) setPage(page);
  const start = page * pageSize;
  const visible = useMemo(() => items.slice(start, start + pageSize), [items, start, pageSize]);
  return { page, pageCount, setPage, start, visible };
}
