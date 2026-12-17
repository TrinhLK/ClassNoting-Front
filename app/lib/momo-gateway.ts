import { createHmac, timingSafeEqual } from "node:crypto";
import { MINUTE_ORDER_REFERENCE } from "./minute-plan";

export type MomoMode = "sandbox" | "production";
export type MomoGateway = { mode: MomoMode; partnerCode: string; accessKey: string; secretKey: string; origin: string; gateway: string };
export type MomoResult = { partnerCode: string; orderId: string; amount: number; resultCode: number; transId?: string; requestId?: string };
export const momoOrderInfo = (order: { minutes: number; reference: string }) => `EzNoting - ${order.minutes} phut - ${order.reference}`;

export function momoGateway(): MomoGateway | null {
  const mode = process.env.MOMO_MERCHANT_MODE;
  const partnerCode = process.env.MOMO_MERCHANT_PARTNER_CODE?.trim();
  const accessKey = process.env.MOMO_MERCHANT_ACCESS_KEY?.trim();
  const secretKey = process.env.MOMO_MERCHANT_SECRET_KEY?.trim();
  const origin = process.env.MOMO_MERCHANT_ORIGIN?.trim();
  if ((mode !== "sandbox" && mode !== "production") || !partnerCode || !accessKey || !secretKey || !origin) return null;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.origin !== origin) return null;
  } catch { return null; }
  return { mode, partnerCode, accessKey, secretKey, origin,
    gateway: mode === "production" ? "https://payment.momo.vn" : "https://test-payment.momo.vn" };
}

type Fields = Record<string, unknown>;
const ipnKeys = ["amount", "extraData", "message", "orderId", "orderInfo", "orderType", "partnerCode", "payType",
  "requestId", "responseTime", "resultCode", "transId"] as const;
const createKeys = ["amount", "extraData", "ipnUrl", "orderId", "orderInfo", "partnerCode", "redirectUrl", "requestId", "requestType"] as const;

function sign(config: MomoGateway, fields: Fields, keys: readonly string[]) {
  const raw = [`accessKey=${config.accessKey}`, ...keys.map(key => `${key}=${fields[key]}`)].join("&");
  return createHmac("sha256", config.secretKey).update(raw).digest();
}

function object(value: unknown): Fields | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : null;
}

function result(fields: Fields, config: MomoGateway): MomoResult | null {
  const { partnerCode, orderId, amount, resultCode, transId } = fields;
  if (partnerCode !== config.partnerCode || typeof orderId !== "string" || !MINUTE_ORDER_REFERENCE.test(orderId)
    || typeof amount !== "number" || !Number.isSafeInteger(amount)
    || typeof resultCode !== "number" || !Number.isSafeInteger(resultCode)) return null;
  const transaction = typeof transId === "number" && Number.isSafeInteger(transId) ? String(transId) : transId;
  if (resultCode === 0 && (typeof transaction !== "string" || !/^[1-9]\d{0,18}$/.test(transaction))) return null;
  return { partnerCode, orderId, amount, resultCode, ...(typeof transaction === "string" ? { transId: transaction } : {}) };
}

export function verifyMomoIpn(config: MomoGateway, value: unknown): (MomoResult & { orderInfo: string }) | null {
  const fields = object(value);
  if (!fields || typeof fields.signature !== "string" || !/^[a-f0-9]{64}$/i.test(fields.signature)
    || fields.orderType !== "momo_wallet" || fields.extraData !== "" || typeof fields.requestId !== "string"
    || typeof fields.orderInfo !== "string" || !/^EzNoting - \d+ phut - EZN[A-F0-9]{12}$/.test(fields.orderInfo)
    || ipnKeys.some(key => typeof fields[key] !== "string" && !Number.isSafeInteger(fields[key]))) return null;
  if (!timingSafeEqual(sign(config, fields, ipnKeys), Buffer.from(fields.signature, "hex"))) return null;
  const verified = result(fields, config);
  return verified && { ...verified, requestId: fields.requestId, orderInfo: fields.orderInfo };
}

async function send(config: MomoGateway, action: "create" | "query", fields: Fields, keys: readonly string[]) {
  const response = await fetch(`${config.gateway}/v2/gateway/api/${action}`, {
    method: "POST", headers: { "Content-Type": "application/json; charset=UTF-8" },
    body: JSON.stringify({ ...fields, signature: sign(config, fields, keys).toString("hex") }),
    signal: AbortSignal.timeout(31_000), redirect: "error", cache: "no-store",
  });
  if (!response.ok) throw new Error("MoMo gateway unavailable");
  const data = object(await response.json());
  if (!data) throw new Error("Invalid MoMo gateway response");
  return data;
}

export async function createMomoCheckout(config: MomoGateway, order: { reference: string; amount: number; minutes: number }) {
  const request = {
    partnerCode: config.partnerCode, orderId: order.reference, requestId: order.reference,
    amount: order.amount, orderInfo: momoOrderInfo(order),
    ipnUrl: `${config.origin}/api/payments/momo/ipn`,
    redirectUrl: `${config.origin}/settings?momo=return#minutes`,
    requestType: "captureWallet", extraData: "", autoCapture: true, lang: "vi",
  };
  const data = await send(config, "create", request, createKeys);
  if (data.resultCode !== 0 || data.partnerCode !== config.partnerCode || data.orderId !== order.reference
    || data.requestId !== request.requestId || data.amount !== order.amount || typeof data.payUrl !== "string") return null;
  const url = new URL(data.payUrl);
  return url.origin === config.gateway && url.pathname.startsWith("/v2/gateway/pay") && !url.username && !url.password ? url.href : null;
}

export async function queryMomoPayment(config: MomoGateway, orderId: string) {
  const request = { partnerCode: config.partnerCode, orderId, requestId: crypto.randomUUID(), lang: "vi" };
  const data = await send(config, "query", request, ["orderId", "partnerCode", "requestId"]);
  const value = result(data, config);
  if (!value || value.orderId !== orderId || data.requestId !== request.requestId) throw new Error("Invalid MoMo query result");
  return value;
}
