import { decode } from "jpeg-js";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import { toDataURL } from "qrcode";
import { MINUTE_PACK } from "./minute-plan";

type Field = [id: string, value: string];
const qrReference = /^EZN[A-F0-9]{12}$/;

function parse(payload: string) {
  if (!/^[\x20-\x7E]*$/.test(payload)) throw new Error("Invalid QR field encoding");
  const fields = new Map<string, string>();
  for (let at = 0; at < payload.length;) {
    const header = payload.slice(at, at + 4);
    if (!/^\d{4}$/.test(header)) throw new Error("Invalid QR field");
    const id = header.slice(0, 2);
    const end = at + 4 + Number(header.slice(2));
    if (end > payload.length || fields.has(id)) throw new Error("Invalid QR field length or ID");
    fields.set(id, payload.slice(at + 4, end));
    at = end;
  }
  return fields;
}

const encode = (fields: Iterable<Field>) => Array.from(fields, ([id, value]) => {
  if (value.length > 99) throw new Error("QR field is too long");
  return id + String(value.length).padStart(2, "0") + value;
}).join("");

function crc16(payload: string) {
  let crc = 0xffff;
  for (const byte of Buffer.from(payload, "ascii")) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

function validateRecipient(payload: string) {
  if (!/6304[A-F0-9]{4}$/.test(payload) || crc16(payload.slice(0, -4)) !== payload.slice(-4)) {
    throw new Error("Invalid VietQR checksum");
  }
  const fields = parse(payload);
  const transfer = parse(fields.get("38") ?? "");
  const recipient = parse(transfer.get("01") ?? "");
  if (fields.get("00") !== "01" || !["11", "12"].includes(fields.get("01") ?? "")
    || fields.get("53") !== "704" || fields.get("58") !== "VN" || transfer.get("00") !== "A000000727"
    || transfer.get("02") !== "QRIBFTTA" || !/^\d{6}$/.test(recipient.get("00") ?? "")
    || !/^[A-Za-z0-9]{3,25}$/.test(recipient.get("01") ?? "")) {
    throw new Error("Unsupported VietQR recipient");
  }
  return fields;
}

export function readMomoVietQr(bytes: Buffer, type: string): string | null {
  try {
    if (type === "image/png" && (bytes.length < 24 || bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 4_000_000)) {
      return null;
    }
    const image = type === "image/png" ? PNG.sync.read(bytes) : decode(bytes, { maxResolutionInMP: 4, maxMemoryUsageInMB: 32 });
    const decoded = jsQR(new Uint8ClampedArray(image.data), image.width, image.height);
    if (!decoded) return null;
    validateRecipient(decoded.data);
    return decoded.data;
  } catch {
    return null;
  }
}

export function momoOrderQrPayload(original: string, reference: string) {
  if (!qrReference.test(reference)) throw new Error("Invalid order reference");
  const fields = validateRecipient(original);
  const additional = parse(fields.get("62") ?? "");
  additional.set("08", reference);
  fields.set("01", "12");
  fields.set("54", String(MINUTE_PACK.priceVnd));
  fields.set("62", encode([...additional].sort(([left], [right]) => left.localeCompare(right))));
  fields.delete("63");
  // Keep MoMo's original account and identifying tags. Only the order fields
  // and EMV checksum change.
  const body = encode([...fields].sort(([left], [right]) => left.localeCompare(right))) + "6304";
  return body + crc16(body);
}

export async function renderMomoOrderQr(original: string, reference: string) {
  return toDataURL(momoOrderQrPayload(original, reference), { width: 540, margin: 4, errorCorrectionLevel: "M" });
}
