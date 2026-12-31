"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Activity, KeyRound, RefreshCw, ShieldCheck, Sparkles, Users, X } from "lucide-react";
import { useAuth } from "@/app/context/AuthContext";
import { isSystemAdminIdentity } from "@/app/lib/admin-identity";
import Button from "@/app/components/ui/Button";
import Card from "@/app/components/ui/Card";
import MomoQrSettings from "@/app/components/MomoQrSettings";
import AdminMinuteOrders from "@/app/components/AdminMinuteOrders";
import AdminMeetingReports from "@/app/components/AdminMeetingReports";
import { MINUTE_PACK } from "@/app/lib/minute-plan";
import type { MinuteBalance } from "@/app/lib/minute-plan";
import { fetchAdminAccounts, readAdminAccounts, updateStoredAdminAccount, type AdminAccount as Account, type AdminAccountsResult as AccountsResult } from "@/app/lib/admin-accounts-cache";

const count = (n: number) => n.toLocaleString("vi-VN");
const formatMinutes = (milliseconds: number) => {
  const seconds = Math.floor(milliseconds / 1_000);
  if (milliseconds > 0 && seconds === 0) return "Dưới 1 giây";
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${count(minutes)} phút${remainder ? ` ${remainder} giây` : ""}`;
};
const formatRemaining = ({ freeMs, paidMs, unlimited }: MinuteBalance) =>
  unlimited ? "Không giới hạn" : formatMinutes(freeMs + paidMs);
const totalRecordingMs = (account: Account) => account.minutes.usedMs + (account.historicalRecordingMs ?? 0);
const date = (value: number | null) => value ? new Intl.DateTimeFormat("vi-VN", {
  dateStyle: "short", timeStyle: "short", timeZone: "Asia/Ho_Chi_Minh",
}).format(value) : "Chưa ghi nhận";

export default function AdminAccountsPage() {
  const { user } = useAuth();
  const isAdmin = isSystemAdminIdentity(user);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(0);
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [searchResult, setSearchResult] = useState<{ query: string; accounts: Account[] } | null>(null);
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [packs, setPacks] = useState("1");
  const [transactionId, setTransactionId] = useState("");
  const [unlimited, setUnlimited] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const identityRef = useRef(user?.uid);
  identityRef.current = user?.uid;
  const requestVersion = useRef(0);
  const mutationBusy = useRef(false);
  const grantAttempt = useRef<{ key: string; operationId: string } | null>(null);

  const request = useCallback(async (path: string, init?: RequestInit) => {
    if (!user || !isSystemAdminIdentity(user)) throw new Error("Không có quyền quản trị.");
    const token = await user.getIdToken();
    const headers = new Headers(init?.headers);
    headers.set("Authorization", `Bearer ${token}`);
    if (!headers.has("Content-Type") && typeof init?.body === "string") headers.set("Content-Type", "application/json");
    const response = await fetch(path, { ...init, cache: "no-store", headers });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Không xử lý được yêu cầu quản trị.");
    return body;
  }, [user]);

  const load = useCallback(async (cursor: string | null = null, targetPage = 0, search?: string, fresh = true) => {
    if (!isSystemAdminIdentity(user)) return;
    const uid = user!.uid;
    const version = ++requestVersion.current;
    setLoading(true); setRefreshing(false); setError(""); setMessage("");
    try {
      const params = new URLSearchParams();
      if (cursor) params.set("cursor", cursor);
      if (search) params.set(search.includes("@") ? "email" : "reference", search);
      const data: AccountsResult = params.size ? await request(`/api/admin/accounts?${params}`) : await fetchAdminAccounts(user!, { fresh });
      if (identityRef.current !== uid || version !== requestVersion.current) return;
      if (search) setSearchResult({ query: search.toLowerCase(), accounts: data.accounts });
      else {
        setAccounts(data.accounts);
        setNextCursor(data.nextCursor);
        setCursors(previous => [...previous.slice(0, targetPage), cursor]);
        setPage(targetPage);
      }
      setSelectedUid(null);
      if (search && !data.accounts.length) setMessage("Không tìm thấy tài khoản khớp với nội dung tra cứu.");
      setLoaded(true);
    } catch (e) {
      if (identityRef.current === uid && version === requestVersion.current) setError(e instanceof Error ? e.message : "Không tải được tài khoản.");
    } finally {
      if (identityRef.current === uid && version === requestVersion.current) setLoading(false);
    }
  }, [request, user]);

  useEffect(() => {
    setAccounts([]); setNextCursor(null); setLoaded(false); setSelectedUid(null); setError(""); setMessage("");
    setPage(0); setCursors([null]); setSearchResult(null); setRefreshing(false);
    const known = isAdmin && user ? readAdminAccounts(user.uid) : undefined;
    if (known && user) {
      // Show the list already on this device, then replace it quietly: a refresh must not
      // block the buttons, close the open panel or undo a change made meanwhile.
      const version = ++requestVersion.current;
      const current = () => version === requestVersion.current;
      setAccounts(known.accounts); setNextCursor(known.nextCursor); setLoaded(true); setLoading(false); setRefreshing(true);
      fetchAdminAccounts(user).then(data => {
        if (current()) { setAccounts(data.accounts); setNextCursor(data.nextCursor); }
      }, e => {
        if (!current()) return;
        // A denied account loses its stored copy, and must not keep reading it here.
        if (!readAdminAccounts(user.uid)) { setAccounts([]); setNextCursor(null); setLoaded(false); setSelectedUid(null); }
        setError(e instanceof Error ? e.message : "Không tải được tài khoản.");
      }).finally(() => { if (current()) setRefreshing(false); });
    } else if (isAdmin) void load(null, 0, undefined, false);
    return () => { requestVersion.current += 1; };
  }, [isAdmin, load, user]);
  const exactSearch = searchResult?.query === query.trim().toLowerCase() ? searchResult : null;
  const canSearchAll = query.trim().includes("@") || /^EZN[A-F0-9]{12}$/i.test(query.trim());
  const visibleAccounts = exactSearch?.accounts ?? accounts;
  const filtered = useMemo(() => {
    const search = query.trim().toLocaleLowerCase("vi");
    return visibleAccounts.filter(account => (exactSearch || !search || `${account.email} ${account.displayName} ${account.pendingReference ?? ""}`.toLocaleLowerCase("vi").includes(search))
      && (filter === "all" || (filter === "enabled" ? !account.disabled : account.disabled)))
      .sort((a, b) => Number(b.isAdmin) - Number(a.isAdmin) || (b.lastSeenAt || 0) - (a.lastSeenAt || 0));
  }, [visibleAccounts, query, filter, exactSearch]);
  const selected = visibleAccounts.find(account => account.uid === selectedUid);
  const validPacks = /^\d+$/.test(packs) && Number(packs) >= 1 && Number(packs) <= 1000;
  const stats = [
    { label: "Tài khoản trên trang", value: accounts.length, Icon: Users },
    { label: "Hoạt động 7 ngày", value: accounts.filter(account => !account.disabled && (account.lastSeenAt || 0) >= Date.now() - 7 * 86400_000).length, Icon: Activity },
    { label: "Có ghi âm", value: accounts.filter(account => totalRecordingMs(account) > 0).length, Icon: Sparkles },
    { label: "Có key riêng", value: accounts.filter(account => account.hasPersonalKey).length, Icon: KeyRound },
  ];

  async function change(action: "grant" | "unlimited" | "approve") {
    if (!selected || selected.disabled || selected.isAdmin || loading || mutationBusy.current || !user) return;
    const target = selected;
    const uid = user.uid;
    requestVersion.current += 1; setRefreshing(false);
    mutationBusy.current = true; setSaving(true); setError(""); setMessage("");
    try {
      const key = `${target.uid}:${Number(packs)}`;
      if (action === "grant" && grantAttempt.current?.key !== key) {
        grantAttempt.current = { key, operationId: crypto.randomUUID() };
      }
      const body = action === "grant" ? { action, packs: Number(packs), operationId: grantAttempt.current?.operationId }
        : action === "unlimited" ? { action, unlimited }
          : { action, reference: target.pendingReference, transactionId: transactionId.trim() };
      const result: { uid: string; minutes: MinuteBalance } = await request(`/api/admin/accounts/${encodeURIComponent(target.uid)}/minutes`, {
        method: "PATCH", body: JSON.stringify(body),
      });
      if (identityRef.current !== uid) return;
      const updateAccount = (account: Account) => account.uid !== result.uid ? account : {
        ...account, minutes: result.minutes, pendingReference: action === "approve" ? null : account.pendingReference,
      };
      updateStoredAdminAccount(uid, updateAccount);
      setAccounts(current => current.map(updateAccount));
      setSearchResult(current => current && { ...current, accounts: current.accounts.map(updateAccount) });
      if (action === "grant") grantAttempt.current = null;
      setUnlimited(result.minutes.unlimited);
      setTransactionId("");
      setMessage(action === "grant" ? `Đã cộng ${count(Number(packs) * MINUTE_PACK.minutes)} phút.`
        : action === "approve" ? `Đã đối soát và cộng ${MINUTE_PACK.minutes} phút.`
          : result.minutes.unlimited ? "Đã bật không giới hạn." : "Đã khôi phục số dư theo phút.");
    } catch (e) { if (identityRef.current === uid) setError(e instanceof Error ? e.message : "Không cập nhật được hạn mức."); }
    finally { mutationBusy.current = false; if (identityRef.current === uid) setSaving(false); }
  }

  if (!isAdmin) return <div className="p-8"><h1 className="text-xl font-bold text-slate-900">Không có quyền quản trị</h1><p className="mt-2 text-sm text-slate-500">Trang này chỉ dành cho tài khoản quản trị hệ thống được chỉ định.</p></div>;

  return <div className="h-full overflow-y-auto px-4 py-6 md:px-8 md:py-8">
    <div className="mx-auto max-w-[1440px] space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div><div className="flex flex-wrap items-center gap-2"><h1 className="text-2xl font-bold text-slate-900">Quản trị hệ thống</h1><span className="inline-flex items-center gap-1 rounded-md bg-primary-50 px-2 py-1 text-xs font-semibold text-primary-700"><ShieldCheck className="h-3.5 w-3.5" />Quản trị viên</span></div><p className="mt-2 text-sm text-slate-500">Tài khoản &amp; số phút ghi âm · {user?.email}</p></div>
        <Button variant="outline" disabled={loading || saving} onClick={() => void load(cursors[page], page, exactSearch?.query)} leftIcon={<RefreshCw className={`h-4 w-4 ${loading || refreshing ? "animate-spin" : ""}`} />}>Làm mới</Button>
      </header>
      <AdminMeetingReports key={user?.uid} request={request} />
      <MomoQrSettings request={request} />
      <AdminMinuteOrders request={request} onApproved={() => void load(cursors[page], page, exactSearch?.query)} />
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">{stats.map(({ label, value, Icon }) => <Card key={label} className="!p-4 md:!p-5"><Icon className="mb-3 h-5 w-5 text-primary-600" /><p className="text-2xl font-bold text-slate-900">{loaded ? count(value) : "—"}</p><h2 className="mt-1 text-xs text-slate-500">{label}</h2></Card>)}</div>
      <p className="text-xs leading-relaxed text-slate-500">Thống kê tính trên trang hiện tại. Hoạt động gần đây dựa trên mốc truy cập, đăng nhập hoặc sử dụng AI.</p>
      <p className="text-xs leading-relaxed text-slate-500">Số phút đã sử dụng gồm thời lượng ghi âm cũ có thể đối chiếu và thời gian ghi từ khi áp dụng hạn mức. Thời lượng cũ chỉ dùng để thống kê.</p>
      {error && <p role="alert" className="rounded-xl border border-red-100 bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {message && <p role="status" className="rounded-xl border border-emerald-100 bg-emerald-50 p-3 text-sm text-emerald-700">{message}</p>}
      <div className={`grid items-start gap-5 ${selected ? "2xl:grid-cols-[minmax(0,1fr)_340px]" : ""}`}>
        <Card padding={false} className="min-w-0 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-4">
            <form className="flex min-w-0 flex-1 flex-wrap gap-2" onSubmit={e => { e.preventDefault(); if (canSearchAll) void load(null, 0, query.trim()); }}>
              <label htmlFor="account-search" className="sr-only">Tìm tên, email hoặc mã chuyển khoản</label><input id="account-search" type="search" value={query} onChange={e => { setQuery(e.target.value); setSelectedUid(null); }} placeholder="Tìm tên, email hoặc mã EZN…" className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm" />
              <Button size="sm" variant="secondary" type="submit" disabled={loading || saving || !canSearchAll}>Tra cứu</Button>
            </form>
            <label className="sr-only" htmlFor="account-state">Trạng thái tài khoản</label><select id="account-state" value={filter} onChange={e => setFilter(e.target.value)} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"><option value="all">Tất cả trạng thái</option><option value="enabled">Đang kích hoạt</option><option value="disabled">Vô hiệu hóa</option></select>
          </div>
          <div className="overflow-x-auto"><table className="w-full min-w-[780px] text-left text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500"><tr>{["Tài khoản", "Hoạt động gần nhất", "Số phút đã sử dụng", "Số phút còn lại", "Key riêng", "Thao tác"].map(label => <th key={label} scope="col" className="px-4 py-3 font-semibold">{label}</th>)}</tr></thead>
            <tbody className="divide-y divide-slate-100">{filtered.map(account => <tr key={account.uid} className={selectedUid === account.uid ? "bg-primary-50/50" : "hover:bg-slate-50/50"}>
              <td className="max-w-[260px] px-4 py-4"><p className="truncate font-semibold text-slate-800">{account.displayName || "Chưa có tên"}</p><p className="mt-0.5 truncate text-xs text-slate-500">{account.email || "Chưa có email"}</p>{account.isAdmin && <span className="mt-1 inline-block text-xs font-medium text-primary-700">Quản trị hệ thống</span>}{account.disabled && <span className="mt-1 inline-block text-xs font-medium text-red-600">Vô hiệu hóa</span>}</td>
              <td className="whitespace-nowrap px-4 py-4 text-xs text-slate-500">{date(account.lastSeenAt)}</td>
              <td className="whitespace-nowrap px-4 py-4 font-semibold tabular-nums text-slate-800">{formatMinutes(totalRecordingMs(account))}</td>
              <td className="whitespace-nowrap px-4 py-4 font-semibold tabular-nums text-primary-700">{formatRemaining(account.minutes)}{account.pendingReference && <p className="font-mono text-xs text-amber-700">{account.pendingReference}</p>}</td>
              <td className="px-4 py-4 text-xs text-slate-500">{account.hasPersonalKey ? "Đã gắn" : "Chưa gắn"}</td>
              <td className="px-4 py-4"><Button size="sm" variant="outline" disabled={account.disabled || account.isAdmin || loading || saving} onClick={() => { setSelectedUid(account.uid); setPacks("1"); setUnlimited(account.minutes.unlimited); setTransactionId(""); setError(""); setMessage(""); }}>Điều chỉnh</Button></td>
            </tr>)}</tbody>
          </table></div>
          {!filtered.length && <p className="p-8 text-center text-sm text-slate-500">{loading ? "Đang tải tài khoản…" : loaded ? "Không có tài khoản phù hợp." : "Chưa tải được dữ liệu. Bấm Làm mới để thử lại."}</p>}
          <nav aria-label="Phân trang tài khoản" className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 p-4 text-xs text-slate-500">
            <span aria-live="polite">{exactSearch ? `${filtered.length} kết quả tra cứu` : `Trang ${page + 1} · ${filtered.length}/${accounts.length} tài khoản`}{(loading || refreshing) && " · Đang cập nhật…"}</span>
            {exactSearch ? <Button size="sm" variant="ghost" onClick={() => { setQuery(""); setSelectedUid(null); }}>Về danh sách</Button>
              : <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={page === 0 || loading || saving} onClick={() => void load(cursors[page - 1], page - 1)}>Trang trước</Button>
                <Button size="sm" variant="outline" disabled={!nextCursor || loading || saving} onClick={() => void load(nextCursor, page + 1)}>Trang sau</Button>
              </div>}
          </nav>
        </Card>
        {selected && <Card className="space-y-5">
          <div className="flex items-center justify-between gap-2"><h2 className="font-bold text-slate-900">Điều chỉnh hạn mức</h2><button type="button" aria-label="Đóng điều chỉnh hạn mức" disabled={saving} onClick={() => setSelectedUid(null)} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"><X className="h-4 w-4" /></button></div>
          <div><p className="font-semibold text-slate-800">{selected.displayName || "Chưa có tên"}</p><p className="mt-1 break-all text-xs text-slate-500">{selected.email}</p><p className="mt-2 text-xs text-slate-500">Tạo lúc: {date(selected.createdAt)}</p></div>
          <dl className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 text-sm text-slate-600">
            <div>
              <dt>Số phút đã sử dụng</dt>
              <dd className="mt-1 font-semibold tabular-nums text-slate-900">{formatMinutes(totalRecordingMs(selected))}</dd>
            </div>
            <div>
              <dt>Số phút còn lại</dt>
              <dd className="mt-1 font-semibold tabular-nums text-primary-700">{formatRemaining(selected.minutes)}</dd>
            </div>
            {!!selected.historicalRecordingMs && <>
              <div className="col-span-2 flex justify-between gap-2 border-t border-slate-200 pt-2">
                <dt>Ghi âm trước hạn mức</dt>
                <dd className="font-medium tabular-nums">{formatMinutes(selected.historicalRecordingMs)}</dd>
              </div>
              <div className="col-span-2 flex justify-between gap-2">
                <dt>Ghi nhận theo hạn mức</dt>
                <dd className="font-medium tabular-nums">{formatMinutes(selected.minutes.usedMs)}</dd>
              </div>
            </>}
            <div className="col-span-2 flex justify-between gap-2 border-t border-slate-200 pt-2">
              <dt>Phút tặng còn lại</dt>
              <dd className="font-medium tabular-nums">{formatMinutes(selected.minutes.freeMs)}</dd>
            </div>
            <div className="col-span-2 flex justify-between gap-2">
              <dt>Phút mua còn lại</dt>
              <dd className="font-medium tabular-nums">{formatMinutes(selected.minutes.paidMs)}</dd>
            </div>
          </dl>
          <form className="space-y-3" onSubmit={e => { e.preventDefault(); if (validPacks) void change("grant"); }}>
            <label htmlFor="minute-packs" className="block text-sm font-medium text-slate-700">Cấp thủ công gói {MINUTE_PACK.minutes} phút</label>
            <input id="minute-packs" inputMode="numeric" type="number" min={1} max={1000} step={1} value={packs} onChange={e => setPacks(e.target.value)} disabled={saving} className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm" />
            <Button type="submit" disabled={!validPacks || saving} loading={saving}>Cộng gói</Button>
          </form>
          {selected.pendingReference && <form className="space-y-3 border-t border-slate-100 pt-4" onSubmit={e => { e.preventDefault(); if (transactionId.trim()) void change("approve"); }}>
            <h3 className="text-sm font-semibold">Đối soát MoMo</h3>
            <p className="text-sm text-slate-600">Đối chiếu {MINUTE_PACK.priceVnd.toLocaleString("vi-VN")}đ và nội dung <strong>{selected.pendingReference}</strong> trong lịch sử MoMo trước khi xác nhận.</p>
            <label htmlFor="payment-transaction" className="block text-sm font-medium">Mã giao dịch</label>
            <input id="momo-transaction" value={transactionId} maxLength={64} onChange={e => setTransactionId(e.target.value)} disabled={saving} className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm" />
            <Button type="submit" disabled={saving || transactionId.trim().length < 5}>Xác nhận đã nhận tiền</Button>
          </form>}
          <div className="space-y-3 border-t border-slate-100 pt-4">
            <label className="flex items-center justify-between gap-3 text-sm font-medium text-slate-700" htmlFor="quota-unlimited">Không giới hạn phút<input id="quota-unlimited" type="checkbox" role="switch" checked={unlimited} onChange={e => setUnlimited(e.target.checked)} disabled={saving} className="h-4 w-4 accent-indigo-600" /></label>
            <Button variant="secondary" disabled={saving || unlimited === selected.minutes.unlimited} onClick={() => void change("unlimited")}>Lưu chế độ</Button>
          </div>
        </Card>}
      </div>
    </div>
  </div>;
}
