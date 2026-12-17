import { applyMomoPaymentResult, getMomoCheckout, getMomoCheckoutDetails, MinuteAccountError,
  reserveMomoCheckout, saveMomoCheckoutUrl } from "./minute-account";
import { createMomoCheckout, queryMomoPayment, type MomoGateway } from "./momo-gateway";

export async function beginMomoCheckout(config: MomoGateway, uid: string) {
  const current = await reserveMomoCheckout(config, uid);
  if (!current.provider || current.checkoutUrl) return current;
  const details = await getMomoCheckoutDetails(config, uid, current.reference);
  const url = await createMomoCheckout(config, details);
  if (!url) {
    const saved = await getMomoCheckout(config, uid);
    if (saved?.reference === current.reference && (saved.checkoutUrl || saved.paidAt || saved.failedAt)) return saved;
    throw new MinuteAccountError("MOMO_CHECKOUT_UNAVAILABLE", "Chưa mở được trang thanh toán MoMo. Hãy kiểm tra trạng thái hoặc thử lại.", 503);
  }
  return (await saveMomoCheckoutUrl(config, uid, current.reference, url)) ?? current;
}

export async function refreshMomoCheckout(config: MomoGateway, uid: string) {
  const current = await getMomoCheckout(config, uid);
  if (!current || current.paidAt || current.failedAt) return current ?? null;
  const result = await queryMomoPayment(config, current.reference);
  await applyMomoPaymentResult(config, result);
  return await getMomoCheckout(config, uid) ?? null;
}
