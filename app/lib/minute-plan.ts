export const FREE_RECORDING_MINUTES = 600;
export const MINUTE_PACK = { minutes: 600, priceVnd: 60_000 } as const;
export const LOW_BALANCE_MS = 60 * 60_000;
export const PREMIUM_MINIMUM_MS = 10 * 60_000;
export const PREMIUM_REQUIRED = "Cần tổng số dư ít nhất 10 phút, tính cả phút tặng và phút mua, để dùng tính năng này.";
export const MINUTE_ORDER_REFERENCE = /^EZN[A-F0-9]{12}$/;
export const MOMO_TRANSACTION_ID = /^[A-Z0-9_-]{5,64}$/;
export const MINUTE_APPROVAL_BATCH_SIZE = 5;

export type MinuteOrder = {
  reference: string;
  createdAt: number;
  paidAt?: number;
  reportedAt?: number;
  reportedTransactionId?: string;
  provider?: "momo-merchant";
  failedAt?: number;
  checkoutUrl?: string;
};

export type AdminMinuteOrder = {
  uid: string;
  email: string;
  displayName: string;
  reference: string;
  date: number;
  disabled: boolean;
  transactionId?: string;
};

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
