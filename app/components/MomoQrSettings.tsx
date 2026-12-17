"use client";

import { useEffect, useState } from "react";
import Button from "./ui/Button";

type QrSettings = { recipient: { name: string; phone: string } | null; qrImage: string | null };

export default function MomoQrSettings({ request }: {
  request: (path: string, init?: RequestInit) => Promise<QrSettings | { ok: boolean }>;
}) {
  const [settings, setSettings] = useState<QrSettings>();
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const path = "/api/admin/momo-qr";
  useEffect(() => {
    if (!file) { setPreview(undefined); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  async function load(save = false) {
    if (busy || (save && !file)) return;
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      if (save && file) await request(path, { method: "PUT", body: file, headers: { "Content-Type": file.type } });
      const data = await request(path);
      if ("recipient" in data) setSettings(data);
      if (save) setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không cập nhật được mã QR.");
    } finally {
      setBusy(false);
    }
  }

  return <details className="rounded-xl border border-slate-200 bg-white p-4"
    onToggle={event => { if (event.currentTarget.open && !settings) void load(); }}>
    <summary className="cursor-pointer text-sm font-semibold text-slate-900">Mã QR nhận tiền MoMo</summary>
    <div className="mt-3 space-y-3 text-sm text-slate-700">
      {settings?.recipient && <>
        <p>Tải ảnh mã nhận tiền lấy trực tiếp từ MoMo của <strong>{settings.recipient.name}</strong> · {settings.recipient.phone}.</p>
        {(preview || settings.qrImage) &&
          // eslint-disable-next-line @next/next/no-img-element
          <img src={preview || settings.qrImage || undefined} width={176} height={176} className="h-auto w-44 max-w-full"
            alt={preview && !saved ? "Xem trước mã QR MoMo sắp lưu" : "Mã QR MoMo đang dùng"} />}
        <form className="flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); void load(true); }}>
          <label className="min-w-0 space-y-1">
            <span className="block">Ảnh PNG hoặc JPG, tối đa 512 KB</span>
            <input type="file" accept="image/png,image/jpeg" className="max-w-full" disabled={busy}
              onChange={event => { setFile(event.target.files?.[0]); setSaved(false); }} />
          </label>
          <Button size="sm" type="submit" disabled={!file || busy}>Lưu mã QR</Button>
        </form>
      </>}
      {settings && !settings.recipient && <p>Chưa cấu hình ví nhận tiền MoMo.</p>}
      {busy && <p role="status">Đang tải…</p>}
      {saved && <p role="status" className="text-emerald-700">Đã lưu mã QR MoMo.</p>}
      {error && <p role="alert" className="text-red-700">{error} <button type="button" onClick={() => void load()} className="underline">Tải lại</button></p>}
    </div>
  </details>;
}
