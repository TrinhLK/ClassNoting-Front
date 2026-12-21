// Vé ngắn hạn cho WebSocket ASR realtime (ClassNoting-Realtime-Server/asr_auth.py).
// Định dạng: v1.<base64url(payload JSON)>.<base64url(HMAC-SHA256(secret, "v1.<payload>"))>
// Chỉ chạy phía server (Worker): cần ASR_TICKET_SECRET.

export const ASR_TICKET_TTL_SECONDS = 60;

export interface AsrTicketPayload {
  uid: string;
  aud: "asr";
  iat: number;
  exp: number;
  jti: string;
}

const encoder = new TextEncoder();

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function signAsrTicket(payload: AsrTicketPayload, secret: string): Promise<string> {
  const body = base64Url(encoder.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`v1.${body}`));
  return `v1.${body}.${base64Url(new Uint8Array(signature))}`;
}

export async function issueAsrTicket(
  uid: string,
  secret: string,
  nowMs = Date.now(),
): Promise<{ ticket: string; expiresAt: number }> {
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + ASR_TICKET_TTL_SECONDS;
  const jti = base64Url(crypto.getRandomValues(new Uint8Array(16)));
  const ticket = await signAsrTicket({ uid, aud: "asr", iat, exp, jti }, secret);
  return { ticket, expiresAt: exp * 1000 };
}
