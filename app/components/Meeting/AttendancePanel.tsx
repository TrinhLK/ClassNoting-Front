"use client";

import { Fragment, useId, useState } from "react";
import { ArrowDown, ArrowDownUp, ArrowUp } from "lucide-react";
import { formatTime } from "@/app/lib/format";
import { usePagination } from "@/app/hooks/usePagination";
import Pagination from "../ui/Pagination";
import type { ParticipantSummary } from "@/app/lib/reports/participant-report";

const clock = new Intl.DateTimeFormat("vi-VN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const names = new Intl.Collator("vi", { numeric: true });
const columns = [
  { key: "name", label: "Người tham gia" },
  { key: "observedSeconds", label: "Có mặt (giờ:phút:giây)" },
  { key: "firstSeen", label: "Thấy lần đầu" },
  { key: "lastSeen", label: "Thấy lần cuối" },
  { key: "commentCount", label: "Bình luận" },
  { key: "speakingSeconds", label: "Phát biểu" },
] as const;
type SortColumn = typeof columns[number]["key"];

function duration(seconds: number) {
  const total = Math.floor(seconds);
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
    .map(part => String(part).padStart(2, "0")).join(":");
}

export default function AttendancePanel({ rows, startedAt, totalComments }: {
  rows: ParticipantSummary[];
  startedAt: number;
  totalComments: number;
}) {
  const [sort, setSort] = useState<{ key: SortColumn; direction: "ascending" | "descending" }>({
    key: "name", direction: "ascending",
  });
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);
  const detailsId = useId();
  const unattributedComments = totalComments - rows.reduce((sum, row) => sum + row.commentCount, 0);
  const sortedRows = rows.map((row, index) => ({ row, index })).sort((a, b) => {
    const left = a.row[sort.key];
    const right = b.row[sort.key];
    if (left == null) return right == null ? 0 : 1;
    if (right == null) return -1;
    const order = sort.key === "name" ? names.compare(a.row.name, b.row.name) : Number(left) - Number(right);
    return sort.direction === "ascending" ? order : -order;
  });
  const { visible, page, pageCount, setPage } = usePagination(sortedRows, 25);
  return (
    <section aria-label="Thời gian tham gia" className="p-4 md:p-6">
      <h2 className="font-semibold text-slate-900">Thời gian tham gia</h2>
      <p className="mt-1 text-sm text-slate-600">Thời lượng ước tính từ các lần quan sát trong Meet cách nhau khoảng 5 giây. Các khoảng mất dữ liệu không được cộng. Thời lượng phát biểu tính từ đoạn lời nói đã gắn được với người tham gia.</p>
      {rows.length > 0 && unattributedComments > 0 && (
        <p className="mt-1 text-sm text-slate-600">{unattributedComments} bình luận chưa ghép được với danh sách người tham gia.</p>
      )}
      {!rows.length ? <p className="mt-4 text-sm text-slate-500">Chưa có dữ liệu người tham gia cho cuộc họp này.</p> : (
        <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                {columns.map(({ key, label }) => {
                  const active = sort.key === key;
                  const Icon = active ? (sort.direction === "ascending" ? ArrowUp : ArrowDown) : ArrowDownUp;
                  return (
                    <th key={key} scope="col" aria-sort={active ? sort.direction : undefined}
                      className={key === "commentCount" ? "text-right" : undefined}>
                      <button type="button" className="inline-flex items-center gap-1.5 whitespace-nowrap px-3 py-2 hover:text-indigo-700"
                        onClick={() => {
                          setSort({ key, direction: active && sort.direction === "ascending" ? "descending" : "ascending" });
                          setPage(0);
                        }}>
                        {label}
                        <Icon aria-hidden="true" className={`size-3.5 ${active ? "text-indigo-600" : "text-slate-400"}`} />
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {visible.map(({ row: { name, observedSeconds, firstSeen, lastSeen, commentCount, speakingSeconds, comments }, index }) => (
                <Fragment key={index}>
                  <tr>
                    <th scope="row" className="px-3 py-2 font-medium text-slate-900">{name}</th>
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums">{observedSeconds === null ? "Không có dữ liệu" : duration(observedSeconds)}</td>
                    <td className="px-3 py-2 tabular-nums">{firstSeen === undefined ? "—" : clock.format(firstSeen)}</td>
                    <td className="px-3 py-2 tabular-nums">{lastSeen === undefined ? "—" : clock.format(lastSeen)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {comments?.length ? (
                        <button type="button"
                          className="min-h-8 min-w-8 rounded-md bg-indigo-50 px-2 font-semibold text-indigo-700 hover:bg-indigo-100"
                          aria-label={`${commentCount} bình luận của ${name}`}
                          aria-expanded={expandedIndex === index}
                          aria-controls={expandedIndex === index ? `${detailsId}-${index}` : undefined}
                          onClick={() => setExpandedIndex(current => current === index ? null : index)}>
                          {commentCount}
                        </button>
                      ) : commentCount}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums">{speakingSeconds === null ? "Chưa xác định" : duration(speakingSeconds)}</td>
                  </tr>
                  {expandedIndex === index && comments?.length ? (
                    <tr id={`${detailsId}-${index}`} className="bg-indigo-50/40">
                      <td colSpan={columns.length} className="px-3 py-3">
                        <ParticipantComments name={name} startedAt={startedAt} comments={comments} />
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination label="người tham gia" page={page} pageCount={pageCount} onChange={setPage} />
    </section>
  );
}


function ParticipantComments({ name, startedAt, comments }: {
  name: string;
  startedAt: number;
  comments: NonNullable<ParticipantSummary["comments"]>;
}) {
  const sorted = [...comments].sort((a, b) => a.timestamp - b.timestamp);
  const { visible, start, page, pageCount, setPage } = usePagination(sorted, 15);
  return (
    <>
      <ul aria-label={`Bình luận của ${name}`} className="grid gap-2">
        {visible.map(({ text, timestamp }, index) => {
          const time = new Date(timestamp);
          const elapsed = (timestamp - startedAt) / 1000;
          return (
            <li key={start + index} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-lg bg-white px-3 py-2">
              {Number.isFinite(time.getTime()) && (
                <time dateTime={time.toISOString()} title={clock.format(time)} className="shrink-0 font-semibold tabular-nums text-indigo-700">
                  {Number.isFinite(elapsed) ? `Phút ${elapsed < 0 ? "−" : ""}${formatTime(Math.abs(elapsed))}` : clock.format(time)}
                </time>
              )}
              <p className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere] text-slate-700">{text}</p>
            </li>
          );
        })}
      </ul>
      <Pagination label={`bình luận của ${name}`} page={page} pageCount={pageCount} onChange={setPage} />
    </>
  );
}
