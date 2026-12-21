import { describe, expect, it } from "vitest";
import { signAsrTicket } from "@/app/lib/asr-ticket";

// Cùng vector với ClassNoting-Realtime-Server/test_asr_auth.py (WORKER_VECTOR):
// nếu đổi định dạng vé ở một bên, test ở cả hai repo phải đổi theo.
const SECRET = "test-secret-0123456789abcdef0123456789";
const WORKER_VECTOR =
  "v1.eyJ1aWQiOiJ1MSIsImF1ZCI6ImFzciIsImlhdCI6MSwiZXhwIjo2MSwianRpIjoiYWJjIn0.RvuergYFL3F8I165oFQliezkPUAme_ccAwi7TCfXnTM";
const PAYLOAD = { uid: "u1", aud: "asr" as const, iat: 1, exp: 61, jti: "abc" };

describe("signAsrTicket", () => {
  it("produces the v1 HMAC-SHA256 format the ASR server verifies", async () => {
    const ticket = await signAsrTicket(PAYLOAD, SECRET);
    expect(ticket).toBe(WORKER_VECTOR);
  });
});
