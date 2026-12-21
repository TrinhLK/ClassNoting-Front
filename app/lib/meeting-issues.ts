export const meetingActions = {
  full: "Tóm tắt cuộc họp",
  docx_fill: "Xuất biên bản Word",
  speaker_names: "Nhận diện người nói",
  extract_json: "Trích xuất công việc",
  fill_placeholders: "Điền mẫu biên bản",
  detect_fill: "Phân tích mẫu biên bản",
} as const;

export type MeetingAction = keyof typeof meetingActions;
export type MeetingNotice = {
  id: string;
  meetingId: string;
  meetingTitle: string;
  action: MeetingAction;
  code: string;
  message: string;
  createdAt: number;
};

export type MeetingIssue = {
  id: string;
  meetingId: string;
  meetingTitle: string;
  reporterUid: string;
  reporterEmail: string;
  description: string;
  createdAt: number;
  reviewedAt?: number;
  localDraft?: boolean;
  relatedError?: MeetingNotice;
};

export type IssuePage<T> = { items: T[]; nextCursor: string | null };
export const reportDescriptionLimit = 2000;
export const issueIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

export const clientSummaryErrors = {
  SUMMARY_NETWORK_ERROR: "Trình duyệt không kết nối được với máy chủ để lấy kết quả tóm tắt. Mở lại cuộc họp để kiểm tra kết quả trước khi thử lại.",
  AI_USAGE_LIMIT: "Đã đạt giới hạn gửi yêu cầu AI. Hãy chờ một phút rồi thử lại.",
  SUMMARY_TIMEOUT: "Trình duyệt đã chờ quá lâu để nhận kết quả. Mở lại cuộc họp để kiểm tra kết quả trước khi thử lại.",
  SUMMARY_DRAFT_SYNC_FAILED: "Bản nháp chưa được đồng bộ đầy đủ. Hãy kiểm tra bản nháp trên thiết bị đang dùng rồi thử lại.",
  SUMMARY_START_FAILED: "Không thể bắt đầu tóm tắt. Hãy thử lại hoặc gửi báo lỗi từ cuộc họp.",
  PREMIUM_MINUTES_REQUIRED: "Tài khoản chưa có quyền sử dụng tính năng tóm tắt. Hãy kiểm tra số dư phút trong Thiết lập tài khoản.",
} as const;

export function meetingAction(value: unknown): MeetingAction | undefined {
  return typeof value === "string" && Object.hasOwn(meetingActions, value) ? value as MeetingAction : undefined;
}
