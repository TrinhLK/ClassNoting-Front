export const FREE_RECORDING_MINUTES = 600;
export const MINUTE_PACK = { minutes: 600, priceVnd: 60_000 } as const;
export const LOW_BALANCE_MS = 60 * 60_000;
export const PREMIUM_MINIMUM_MS = 10 * 60_000;
export const PREMIUM_REQUIRED = "Cần tổng số dư ít nhất 10 phút, tính cả phút tặng và phút mua, để dùng tính năng này.";

export interface MinuteBalance {
  freeMs: number;
  paidMs: number;
  usedMs: number;
  unlimited: boolean;
  canUsePremium: boolean;
}

export interface RecordingAllowance extends MinuteBalance {
  serverTime: number;
  stopAt: number | null;
  leaseUntil: number | null;
}
