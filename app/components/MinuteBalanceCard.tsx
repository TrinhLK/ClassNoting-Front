"use client";

import { useEffect, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { minuteRequest } from "../lib/minute-client";
import { rememberAccountUsage } from "../hooks/useMinuteBalance";
import { formatMinutes, FREE_RECORDING_MINUTES, LOW_BALANCE_MS, MINUTE_PACK, MOMO_TRANSACTION_ID, PREMIUM_REQUIRED, TOKENS_COUNTED_SINCE } from "../lib/minute-plan";
import type { MinuteBalance, MinuteOrder, TokenUsage } from "../lib/minute-plan";
import Button from "./ui/Button";
import Card from "./ui/Card";
import Modal from "./ui/Modal";

type Account = {
  balance: MinuteBalance; tokens?: TokenUsage | null; order: MinuteOrder | null; recipient: { phone: string; name: string } | null;
  merchantCheckout?: boolean; sandboxCheckout?: boolean;
};

export default function MinuteBalanceCard() {
  const { user } = useAuth();
  const uid = user?.uid;
  const [state, setState] = useState<{ uid: string; account: Account } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [qr, setQr] = useState<{ uid: string; reference: string; image: string | null; prefilled: boolean }>();
  const [qrExpanded, setQrExpanded] = useState(false);
  const [report, setReport] = useState<{ reference: string; id: string }>();
  const [sandboxOrder, setSandboxOrder] = useState<MinuteOrder | null>();
  const account = state?.uid === uid ? state?.account : undefined;
  const pending = account?.order && !account.order.paidAt && !account.order.failedAt ? account.order : null;
  const merchantPending = pending?.provider === "momo-merchant" ? pending : null;
  const merchantPendingReference = merchantPending?.reference;
  const reference = merchantPending ? undefined : pending?.reference;
  const qrImage = qr && qr.uid === uid && qr.reference === reference ? qr.image : null;
  const prefilled = !!qrImage && qr?.prefilled;
  const transactionId = report?.reference === reference ? report?.id ?? "" : pending?.reportedTransactionId ?? "";

  // Keeps the sidebar in step with what this card shows.
  useEffect(() => { if (state) rememberAccountUsage(state.uid, state.account); }, [state]);

  useEffect(() => {
    if (!uid) return;
    let ignore = false;
    minuteRequest<Account>("/api/minutes").then(data => {
      if (!ignore) setState({ uid, account: data });
    }, () => { if (!ignore) setError("Không tải được số phút sử dụng."); });
    return () => { ignore = true; };
  }, [uid]);

  useEffect(() => {
    if (!uid || !reference) return;
    let ignore = false;
    minuteRequest<{ qrImage: string | null; prefilled: boolean }>("/api/minutes/momo-qr").then(({ qrImage, prefilled }) => {
      if (!ignore) setQr({ uid, reference, image: qrImage, prefilled });
    }).catch(() => { /* Manual transfer details remain available. */ });
    return () => { ignore = true; };
  }, [uid, reference]);

  useEffect(() => {
    if (!uid || !merchantPendingReference || new URLSearchParams(window.location.search).get("momo") !== "return") return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;
    const check = async () => {
      attempts++;
      try {
        const data = await minuteRequest<Account>("/api/minutes");
        if (!active) return;
        setState(current => current?.uid === uid && current.account.order?.reference === merchantPendingReference
          ? { uid, account: data } : current);
        if (data.order?.reference !== merchantPendingReference || data.order.paidAt || data.order.failedAt) return;
      } catch { /* The manual status check stays available. */ }
      if (active && attempts < 5) timer = setTimeout(check, 2500);
    };
    timer = setTimeout(check, 1200);
    return () => { active = false; clearTimeout(timer); };
  }, [uid, merchantPendingReference]);

  async function request(purchase = false) {
    if (!uid || busy) return;
    setBusy(true);
    setError("");
    try {
      if (purchase) await minuteRequest("/api/minutes", { method: "POST" });
      else if (merchantPending && account?.merchantCheckout) {
        await minuteRequest("/api/payments/momo/checkout", { method: "PATCH" });
      }
      setState({ uid, account: await minuteRequest<Account>("/api/minutes") });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể tạo yêu cầu thanh toán.");
    } finally { setBusy(false); }
  }

  async function testCheckout(refresh: boolean) {
    if (!uid || busy || !account?.sandboxCheckout) return;
    setBusy(true);
    setError("");
    try {
      const { order } = await minuteRequest<{ order: MinuteOrder | null }>("/api/payments/momo/checkout", {
        method: refresh ? "PATCH" : "POST",
      });
      setSandboxOrder(order);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thử được thanh toán MoMo.");
    } finally { setBusy(false); }
  }

  async function reportPayment() {
    const id = transactionId.trim().toUpperCase();
    if (!uid || !pending || busy || !MOMO_TRANSACTION_ID.test(id)) return;
    setBusy(true);
    setError("");
    try {
      const { order } = await minuteRequest<{ order: MinuteOrder }>("/api/minutes/report", {
        method: "POST", body: JSON.stringify({ reference: pending.reference, transactionId: id }),
      });
      setState(current => current?.uid === uid && current.account.order?.reference === order.reference
        ? { uid, account: { ...current.account, order } } : current);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không gửi được thông báo thanh toán.");
    } finally { setBusy(false); }
  }

  const balance = account?.balance;
  const tokens = account?.tokens;
  return <Card className="space-y-4">
    <section id="minutes" className="scroll-mt-6 space-y-4" aria-labelledby="minutes-heading">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="minutes-heading" className="font-semibold text-slate-900">Phút ghi âm và token AI</h2>
          <p className="mt-1 text-sm text-slate-600">Mỗi tài khoản được tặng {FREE_RECORDING_MINUTES} phút ghi âm và nhận dạng lời nói trực tiếp.</p>
        </div>
        <Button size="sm" variant="outline" onClick={() => void request()} disabled={busy}>Làm mới</Button>
      </div>
      {balance && <dl className="grid gap-3 rounded-xl bg-slate-50 p-3 text-sm sm:grid-cols-3">
        <div><dt className="text-slate-600">Đã dùng</dt><dd className="text-base font-semibold">{formatMinutes(balance.usedMs)} phút</dd></div>
        <div>
          <dt className="text-slate-600">Còn lại</dt>
          <dd className="text-base font-semibold">{balance.unlimited ? "Không giới hạn" : `${formatMinutes(balance.freeMs + balance.paidMs)} phút`}</dd>
          {!balance.unlimited && <dd className="text-xs text-slate-600">Tặng {formatMinutes(balance.freeMs)} · Mua {formatMinutes(balance.paidMs)}</dd>}
        </div>
        <div>
          <dt className="text-slate-600">Token AI đã dùng</dt>
          <dd className="text-base font-semibold">{tokens ? (tokens.inputTokens + tokens.outputTokens).toLocaleString("vi-VN") : "Chưa tải được"}</dd>
          {tokens && <dd className="text-xs text-slate-600">AI đọc {tokens.inputTokens.toLocaleString("vi-VN")} · AI viết {tokens.outputTokens.toLocaleString("vi-VN")}</dd>}
        </div>
      </dl>}
      {balance && <p className="text-xs text-slate-600">Token là lượng chữ AI đọc và viết khi tóm tắt, tạo Live Insight hoặc trả lời câu hỏi. Token không trừ vào số phút và được tính từ ngày {TOKENS_COUNTED_SINCE}.</p>}
      {balance && !balance.unlimited && balance.freeMs + balance.paidMs <= LOW_BALANCE_MS &&
        <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          {balance.freeMs + balance.paidMs > 0 ? "Số dư còn khoảng 60 phút hoặc ít hơn." : "Bạn đã hết phút ghi âm."} Cuộc họp tự dừng và lưu khi hết phút.
        </p>}
      <p className="text-sm text-slate-600">Live Insight, tóm tắt lại, chia sẻ và tải xuống áp dụng cả cho cuộc họp cũ. {balance?.canUsePremium ? "Tài khoản của bạn đang dùng được các tính năng này." : PREMIUM_REQUIRED}</p>
      {!balance?.unlimited && account && <div className="space-y-3 border-t border-slate-200 pt-4">
        <h3 className="font-semibold text-slate-900">Mua {MINUTE_PACK.minutes} phút với giá {MINUTE_PACK.priceVnd.toLocaleString("vi-VN")}đ qua MoMo</h3>
        {merchantPending ? <div className="space-y-2 text-sm text-slate-700">
          <p>Đơn <strong className="font-mono">{merchantPending.reference}</strong> đang chờ MoMo xác nhận.</p>
          <div className="flex flex-wrap items-center gap-3">
            {merchantPending.checkoutUrl
              ? <a className="font-semibold text-primary-700 underline" href={merchantPending.checkoutUrl}>Mở trang thanh toán MoMo</a>
              : account.merchantCheckout && <Button size="sm" onClick={() => void request(true)} disabled={busy}>Mở lại thanh toán</Button>}
            {account.merchantCheckout && <Button size="sm" variant="outline" onClick={() => void request()} disabled={busy}>Kiểm tra thanh toán</Button>}
          </div>
        </div> : account.recipient || account.merchantCheckout ? pending && account.recipient ? <>
          {qrImage && <div className="flex flex-col items-center gap-4 rounded-xl border border-slate-200 p-4 sm:flex-row sm:items-start">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={qrImage} alt={`Mã QR nhận tiền MoMo của ${account.recipient.name}`}
              width={288} height={288} className="h-auto w-72 max-w-full" onError={() => setQr(undefined)} />
            <div className="space-y-2 text-sm text-slate-700">
              <p className="font-semibold">{prefilled ? "Quét mã bằng ứng dụng hỗ trợ VietQR" : "Quét mã trong ứng dụng MoMo"}</p>
              <p>Kiểm tra người nhận <strong>{account.recipient.name}</strong> và số tiền <strong>{MINUTE_PACK.priceVnd.toLocaleString("vi-VN")}đ</strong>.</p>
              <div className="flex flex-wrap items-center gap-3">
                <Button size="sm" variant="outline" onClick={() => setQrExpanded(true)}>Phóng to mã QR</Button>
                <a href={qrImage} download={qrImage.startsWith("data:image/jpeg") ? "Ma-nhan-tien-MoMo.jpg" : "Ma-nhan-tien-MoMo.png"}
                  className="inline-block font-semibold text-primary-700 underline">Tải ảnh mã QR</a>
              </div>
            </div>
            <Modal isOpen={qrExpanded} onClose={() => setQrExpanded(false)} title="Mã QR nhận tiền MoMo" size="lg">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={qrImage} alt={`Mã QR nhận tiền MoMo của ${account.recipient.name}`}
                className="mx-auto block max-h-[68dvh] w-full object-contain" />
            </Modal>
          </div>}
          <dl className="grid gap-1 text-sm text-slate-700">
            {!qrImage && <>
              <div><dt className="inline">Người nhận MoMo </dt><dd className="inline font-semibold">{account.recipient.name}</dd></div>
              <div><dt className="inline">Số điện thoại </dt><dd className="inline font-semibold">{account.recipient.phone}</dd></div>
            </>}
            <div><dt className="inline">Nội dung chuyển tiền </dt><dd className="inline font-mono font-semibold">{pending.reference}</dd></div>
          </dl>
          <Button size="sm" variant="outline" onClick={async () => {
            try { await navigator.clipboard.writeText(pending.reference); setCopied(true); }
            catch { setError("Không sao chép được mã. Bạn có thể chọn và sao chép trực tiếp."); }
          }}>{copied ? "Đã sao chép" : "Sao chép mã đối soát"}</Button>
          <p className="text-sm text-slate-600">{prefilled
            ? "QR đã có số tiền và mã đối soát. Nếu ứng dụng bỏ trống nội dung, hãy dán mã ở trên."
            : "Dán mã đối soát vào lời nhắn trong MoMo và kiểm tra số tiền."} Phút sẽ được cộng sau khi quản trị viên đối chiếu.</p>
          <form className="space-y-2 rounded-xl border border-slate-200 p-3" onSubmit={event => { event.preventDefault(); void reportPayment(); }}>
            <label htmlFor="report-momo-transaction" className="block text-sm font-semibold">Báo đã chuyển tiền</label>
            <p className="text-sm text-slate-600">Lấy mã giao dịch trong lịch sử MoMo sau khi chuyển thành công.</p>
            <div className="flex flex-wrap items-center gap-2">
              <input id="report-momo-transaction" aria-label="Mã giao dịch MoMo" value={transactionId}
                disabled={busy} maxLength={64} placeholder="Mã giao dịch MoMo"
                onChange={event => setReport({ reference: pending.reference, id: event.target.value })}
                className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm" />
              <Button size="sm" type="submit" disabled={busy || !MOMO_TRANSACTION_ID.test(transactionId.trim().toUpperCase())
                || transactionId.trim().toUpperCase() === pending.reportedTransactionId}>Gửi đối soát</Button>
            </div>
            {!!pending.reportedAt && <p role="status" className="text-sm text-emerald-700">Đã báo chuyển tiền, đang chờ quản trị viên đối soát.</p>}
          </form>
        </> : <Button onClick={() => { setCopied(false); void request(true); }} disabled={busy}>{account.merchantCheckout ? "Tạo đơn thanh toán MoMo" : "Tạo yêu cầu thanh toán MoMo"}</Button>
        : <p className="text-sm text-slate-600">Thanh toán MoMo đang được thiết lập.</p>}
        {account.order?.failedAt && !account.order.paidAt && <p role="status" className="text-sm text-slate-600">Đơn trước đã kết thúc. Anh có thể tạo đơn mới.</p>}
        {account.order?.paidAt && <p role="status" className="text-sm text-emerald-700">Giao dịch {account.order.reference} đã được xác nhận.</p>}
      </div>}
      {account?.sandboxCheckout && <div className="space-y-2 border-t border-slate-200 pt-4 text-sm">
        <h3 className="font-semibold">Kiểm thử cổng MoMo</h3>
        <p>Giao dịch trong MoMo Test chỉ ghi nhận kết quả thử nghiệm.</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => void testCheckout(false)} disabled={busy}>Tạo đơn thử</Button>
          <Button size="sm" variant="outline" onClick={() => void testCheckout(true)} disabled={busy}>Kiểm tra đơn thử</Button>
          {sandboxOrder?.checkoutUrl && !sandboxOrder.paidAt && !sandboxOrder.failedAt && <a className="font-semibold text-primary-700 underline" href={sandboxOrder.checkoutUrl}>Mở MoMo Test</a>}
        </div>
        {sandboxOrder && <p role="status">{sandboxOrder.reference} · {sandboxOrder.paidAt ? "Đã nhận xác nhận thử nghiệm" : sandboxOrder.failedAt ? "Giao dịch thử đã kết thúc" : "Đang chờ kết quả thử"}</p>}
      </div>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </section>
  </Card>;
}
