import { applyMomoPaymentResult, MinuteAccountError } from "@/app/lib/minute-account";
import { momoGateway, verifyMomoIpn } from "@/app/lib/momo-gateway";

export async function POST(req: Request) {
  const config = momoGateway();
  if (!config) return new Response(null, { status: 503 });
  const reader = req.body?.getReader();
  if (!reader) return new Response(null, { status: 400 });
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 16_384) {
        await reader.cancel();
        return new Response(null, { status: 413 });
      }
      chunks.push(value);
    }
    const event = verifyMomoIpn(config, JSON.parse(Buffer.concat(chunks).toString("utf8")));
    if (!event) return new Response(null, { status: 401 });
    await applyMomoPaymentResult(config, event);
    return new Response(null, { status: 204 });
  } catch (err) {
    return new Response(null, { status: err instanceof SyntaxError ? 400 : err instanceof MinuteAccountError ? err.status : 503 });
  }
}
