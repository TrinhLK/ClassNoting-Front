import { getAdminDb } from "./firebase-admin";

export const MOMO_QR_MAX_BYTES = 512 * 1024;
const qrRef = () => getAdminDb().collection("server_payment_settings").doc("momo_qr");

export async function getMomoPaymentQr(phone: string): Promise<string | null> {
  const record = (await qrRef().get()).data();
  return record?.phone === phone && typeof record.image === "string" ? record.image : null;
}

export async function saveMomoPaymentQr(req: Request, phone: string, adminUid: string) {
  const type = req.headers.get("content-type");
  if (type !== "image/png" && type !== "image/jpeg") return false;
  const reader = req.body?.getReader();
  if (!reader) return false;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MOMO_QR_MAX_BYTES) {
      await reader.cancel();
      return false;
    }
    chunks.push(value);
  }
  const bytes = Buffer.concat(chunks, size);
  const signature = type === "image/png" ? "89504e470d0a1a0a" : "ffd8ff";
  if (!bytes.subarray(0, signature.length / 2).equals(Buffer.from(signature, "hex"))) return false;
  const image = `data:${type};base64,${bytes.toString("base64")}`;
  await qrRef().set({ phone, image, updatedAt: Date.now(), updatedBy: adminUid });
  return true;
}
