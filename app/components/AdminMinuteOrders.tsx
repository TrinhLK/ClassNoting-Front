"use client";

import { useState } from "react";
import { useGlobalUI } from "../context/GlobalUIProvider";
import { MINUTE_APPROVAL_BATCH_SIZE, MINUTE_PACK, MOMO_TRANSACTION_ID, type AdminMinuteOrder } from "../lib/minute-plan";
import Button from "./ui/Button";
import Pagination from "./ui/Pagination";
import { usePagination } from "../hooks/usePagination";

type OrderList = { orders: AdminMinuteOrder[]; nextCursor: string | null };
type Result = { reference: string; ok: boolean; error?: string };
type View = "pending" | "approved";
const PAGE_SIZE = 25;
const money = (n: number) => `${n.toLocaleString("vi-VN")}đ`;
const date = new Intl.DateTimeFormat("vi-VN", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Ho_Chi_Minh" });
const path = "/api/admin/minute-orders";

export default function AdminMinuteOrders({ request, onApproved }: {
  request: (path: string, init?: RequestInit) => Promise<unknown>;
  onApproved: () => void;
}) {
  const { confirm } = useGlobalUI();
  const [view, setView] = useState<View>("pending");
  const [list, setList] = useState<OrderList>();
  const [approvedPage, setApprovedPage] = useState(0);
  const [approvedCursors, setApprovedCursors] = useState<Array<string | undefined>>([]);
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState(false);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [failures, setFailures] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const disabled = busy || working;
  const orders = list?.orders ?? [];
  const txn = (order: AdminMinuteOrder) => (edits[order.reference] ?? order.transactionId ?? "").trim().toUpperCase();
  const eligible = (order: AdminMinuteOrder) => !order.disabled && MOMO_TRANSACTION_ID.test(txn(order));
  const approvable = view === "pending" ? orders.filter(eligible) : [];
  const chosen = approvable.filter(order => selected.has(order.reference));
  const pending = usePagination(view === "pending" ? orders : [], PAGE_SIZE);
  const visible = view === "pending" ? pending.visible : orders;

  async function load(target = view, cursor?: string, targetPage = 0) {
    if (disabled) return;
    setBusy(true);
    setView(target);
    setError("");
    setNotice("");
    if (target !== view || (!cursor && targetPage === 0 && view === "pending")) {
      setList(undefined);
      pending.setPage(0);
      setSelected(new Set());
      setEdits({});
      setFailures({});
    }
    const params = new URLSearchParams();
    if (target === "approved") params.set("view", "approved");
    if (cursor) params.set("cursor", cursor);
    try {
      const data = await request(`${path}?${params}`) as OrderList;
      setList(data);
      if (target === "approved") {
        setApprovedPage(targetPage);
        setApprovedCursors(current => [...current.slice(0, targetPage), cursor]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không tải được danh sách đơn.");
    } finally { setBusy(false); }
  }

  async function approve(targets: AdminMinuteOrder[]) {
    if (disabled || !targets.length || targets.some(order => !eligible(order))) return;
    const entries = targets.map(order => ({ uid: order.uid, reference: order.reference, transactionId: txn(order) }));
    setError(""); setNotice("");
    if (new Set(entries.map(entry => entry.transactionId)).size !== entries.length) {
      setError("Có mã giao dịch trùng nhau trong nhóm đơn được chọn. Hãy kiểm tra trước khi duyệt.");
      return;
    }
    setWorking(true);
    const total = targets.length;
    try {
      if (!await confirm({
        title: `Duyệt ${total} đơn mua phút?`,
        message: `Xác nhận anh đã đối chiếu từng giao dịch trên MoMo, gồm mã EZN, mã giao dịch và số tiền ${money(MINUTE_PACK.priceVnd)} mỗi đơn. Tổng tiền ${money(total * MINUTE_PACK.priceVnd)}.`,
        confirmText: "Đã đối soát, duyệt đơn",
      })) return;
      const results: Result[] = [];
      for (let index = 0; index < entries.length; index += MINUTE_APPROVAL_BATCH_SIZE) {
        const batch = entries.slice(index, index + MINUTE_APPROVAL_BATCH_SIZE);
        try {
          const response = await request(path, { method: "POST", body: JSON.stringify({ reconciled: true, orders: batch }) }) as { results: Result[] };
          results.push(...response.results);
        } catch (err) {
          const message = err instanceof Error ? err.message : "Chưa xác nhận được. Hãy thử lại.";
          results.push(...entries.slice(index).map(entry => ({ reference: entry.reference, ok: false, error: message })));
          break;
        }
      }
      const completed = new Set(results.filter(result => result.ok).map(result => result.reference));
      const failed = results.filter(result => !result.ok);
      setFailures(Object.fromEntries(failed.map(result => [result.reference, result.error || "Không duyệt được đơn."])));
      setList(current => current && { ...current, orders: current.orders.filter(order => !completed.has(order.reference)) });
      pending.setPage(0);
      setSelected(previous => new Set([...previous].filter(reference => !completed.has(reference))));
      setNotice(`Đã duyệt ${completed.size}/${total} đơn.${failed.length ? ` Còn ${failed.length} đơn cần kiểm tra.` : ""}`);
      if (completed.size) onApproved();
    } finally { setWorking(false); }
  }

  return <details className="rounded-xl border border-slate-200 bg-white p-4"
    onToggle={event => { if (event.currentTarget.open && !list && !error) void load(); }}>
    <summary className="cursor-pointer text-sm font-semibold text-slate-900">Đơn mua phút qua MoMo</summary>
    <div className="mt-3 space-y-3">
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant={view === "pending" ? "primary" : "outline"} aria-pressed={view === "pending"}
          disabled={disabled} onClick={() => void load("pending")}>Chờ đối soát</Button>
        <Button type="button" size="sm" variant={view === "approved" ? "primary" : "outline"} aria-pressed={view === "approved"}
          disabled={disabled} onClick={() => void load("approved")}>Đã duyệt</Button>
        <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => void load()}>Làm mới đơn</Button>
      </div>
      {view === "pending" && <div className="flex flex-wrap items-center gap-2 text-sm">
        <Button size="sm" variant="outline" disabled={disabled || !approvable.length}
          onClick={() => setSelected(new Set(approvable.map(order => order.reference)))}>Chọn tất cả đơn có mã hợp lệ ({approvable.length})</Button>
        {!!selected.size && <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setSelected(new Set())}>Bỏ chọn</Button>}
        <Button size="sm" disabled={disabled || !chosen.length} onClick={() => void approve(chosen)}>Duyệt {chosen.length} đơn đã chọn</Button>
        <p className="basis-full text-xs text-slate-600">Chỉ duyệt sau khi kiểm tra tiền đã về trên MoMo. Mã do người mua gửi là thông tin để đối chiếu.</p>
      </div>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="text-sm text-slate-700">{notice}</p>}
      {(busy || working) && <p role="status" className="text-sm text-slate-500">{busy ? "Đang tải đơn…" : "Đang xử lý nhóm đơn…"}</p>}
      {list && !orders.length && <p className="text-sm text-slate-500">{view === "pending" ? "Không có đơn chờ đối soát." : "Chưa có đơn đã duyệt."}</p>}
      {!!visible.length && <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-sm">
        <thead className="bg-slate-50 text-slate-600"><tr>
          {view === "pending" && <th scope="col" className="p-2">Chọn</th>}
          {["Tài khoản", "Mã EZN", view === "pending" ? "Tình trạng" : "Ngày duyệt", "Mã giao dịch MoMo", "Số tiền"].map(title =>
            <th key={title} scope="col" className="p-2">{title}</th>)}
          {view === "pending" && <th scope="col" className="p-2">Thao tác</th>}
        </tr></thead>
        <tbody className="divide-y divide-slate-100">{visible.map(order => <tr key={order.reference}>
          {view === "pending" && <td className="p-2"><input type="checkbox" aria-label={`Chọn đơn ${order.reference}`}
            checked={selected.has(order.reference)} disabled={disabled || !eligible(order)}
            onChange={event => { const checked = event.target.checked; setSelected(previous => {
              const next = new Set(previous);
              if (checked) next.add(order.reference); else next.delete(order.reference);
              return next;
            }); }} /></td>}
          <td className="p-2"><p className="font-semibold">{order.displayName || order.email || order.uid}</p>
            {order.displayName && order.email && <p className="text-xs text-slate-500">{order.email}</p>}</td>
          <td className="p-2 font-mono text-xs">{order.reference}</td>
          <td className="p-2"><p>{view === "pending" ? (order.transactionId ? "Khách báo đã chuyển" : "Chưa báo chuyển") : date.format(order.date)}</p>
            {view === "pending" && <p className="text-xs text-slate-500">{date.format(order.date)}</p>}</td>
          <td className="p-2">{view === "pending"
            ? <input aria-label={`Mã giao dịch của đơn ${order.reference}`} maxLength={64} placeholder="Nhập từ lịch sử MoMo"
              value={edits[order.reference] ?? order.transactionId ?? ""} disabled={disabled || order.disabled}
              onChange={event => { const value = event.target.value; setEdits(previous => ({ ...previous, [order.reference]: value })); }}
              className="w-44 rounded-lg border border-slate-200 px-2 py-1 text-xs" />
            : order.transactionId}
            {failures[order.reference] && <p role="alert" className="mt-1 text-xs text-red-700">{failures[order.reference]}</p>}</td>
          <td className="p-2">{money(MINUTE_PACK.priceVnd)}</td>
          {view === "pending" && <td className="p-2"><Button size="sm" variant="outline" disabled={disabled || !eligible(order)}
            onClick={() => void approve([order])}>Duyệt</Button></td>}
        </tr>)}</tbody>
      </table></div>}
      {view === "pending" ? (
        <Pagination label="đơn chờ đối soát" page={pending.page} pageCount={pending.pageCount}
          disabled={disabled} onChange={pending.setPage} />
      ) : list && (
        <Pagination label="đơn đã duyệt" page={approvedPage} hasNext={!!list.nextCursor} disabled={disabled}
          onChange={target => void load("approved", target > approvedPage ? list.nextCursor ?? undefined : approvedCursors[target], target)} />
      )}
    </div>
  </details>;
}
