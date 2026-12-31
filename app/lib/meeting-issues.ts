import { PERSONAL_BALANCE_EMPTY, SYSTEM_BALANCE_EMPTY } from "./ai-errors";

export const meetingActions = {
  full: "Tóm tắt cuộc họp",
  docx_fill: "Xuất biên bản Word",
  speaker_names: "Nhận diện người nói",
  extract_json: "Trích xuất công việc",
  fill_placeholders: "Điền mẫu biên bản",
  detect_fill: "Phân tích mẫu biên bản",
} as const;

/** Notice code for a finished report; every other code is a failure. */
export const SUMMARY_DONE = "SUMMARY_COMPLETED";

export type MeetingAction = keyof typeof meetingActions;
export type MeetingNotice = {
  id: string;
  meetingId: string;
  meetingTitle: string;
  action: MeetingAction;
  code: string;
  message: string;
  createdAt: number;
  readAt?: number;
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
export type MeetingNoticePage = IssuePage<MeetingNotice> & { readThrough: number };
export const maxNoticeReadBatch = 100;
export const reportDescriptionLimit = 2000;
export const issueIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

export const clientSummaryErrors = {
  SUMMARY_NETWORK_ERROR: "Trình duyệt không kết nối được với máy chủ để lấy kết quả tóm tắt. Mở lại cuộc họp để kiểm tra kết quả trước khi thử lại.",
  AI_USAGE_LIMIT: "Đã đạt giới hạn gửi yêu cầu AI. Hãy chờ một phút rồi thử lại.",
  AI_BALANCE_EMPTY: SYSTEM_BALANCE_EMPTY,
  PERSONAL_AI_BALANCE_EMPTY: PERSONAL_BALANCE_EMPTY,
  SUMMARY_TIMEOUT: "Trình duyệt đã chờ quá lâu để nhận kết quả. Mở lại cuộc họp để kiểm tra kết quả trước khi thử lại.",
  SUMMARY_DRAFT_SYNC_FAILED: "Bản nháp chưa được đồng bộ đầy đủ. Hãy kiểm tra bản nháp trên thiết bị đang dùng rồi thử lại.",
  SUMMARY_START_FAILED: "Không thể bắt đầu tóm tắt. Hãy thử lại hoặc gửi báo lỗi từ cuộc họp.",
  PREMIUM_MINUTES_REQUIRED: "Tài khoản chưa có quyền sử dụng tính năng tóm tắt. Hãy kiểm tra số dư phút trong Thiết lập tài khoản.",
} as const;

export function meetingAction(value: unknown): MeetingAction | undefined {
  return typeof value === "string" && Object.hasOwn(meetingActions, value) ? value as MeetingAction : undefined;
}


type Guidance = { text: string; link?: { href: string; label: string } };
const geminiSettings = { href: "/settings#gemini", label: "Mở thiết lập Gemini" };
const refreshMeeting = { text: "Mở lại cuộc họp để tải dữ liệu mới nhất. Chờ mọi thao tác sửa transcript hoặc người nói hoàn tất rồi thử lại." };
const checkResult = { text: "Mở lại cuộc họp để kiểm tra xem kết quả đã được lưu chưa. Nếu chưa, chờ một lúc rồi thử lại." };
const retryLater = { text: "Chờ vài phút rồi thực hiện lại thao tác. Nếu lỗi lặp lại, gửi báo lỗi kèm mã tham chiếu bên dưới." };
const checkOutput = { text: "Kiểm tra nội dung cuộc họp rồi thử lại. Nếu đang dùng mẫu riêng, hãy thử mẫu mặc định để kiểm tra lỗi có liên quan đến bố cục hay không." };
const fixTemplate = { text: "Mở lại danh sách mẫu, kiểm tra các đề mục và lưu lại mẫu. Nếu file mẫu Word không mở được, hãy tải lại bản .docx hợp lệ." };
const verifyKey = { text: "Kiểm tra API key, quyền dùng model và hạn mức tại dự án Gemini của bạn. Cập nhật key trong EzNoting nếu cần.", link: geminiSettings };
const usePersonalKey = { text: "Thử lại khi AI dùng chung hoạt động hoặc thiết lập API key Gemini riêng nếu bạn có sẵn.", link: geminiSettings };
const guidance: Record<string, Guidance> = {
  AI_SOURCE_CHANGED: refreshMeeting,
  AI_MEETING_REQUIRED: { text: "Chọn lại cuộc họp đã lưu trong danh sách cuộc họp rồi thực hiện lại thao tác." },
  AI_TEMPLATE_INVALID: fixTemplate,
  AI_TEMPLATE_CHANGED: fixTemplate,
  AI_TEMPLATE_VERSION_REQUIRED: { text: "Tải lại trang để cập nhật ứng dụng, sau đó chọn lại mẫu biên bản." },
  AI_SUMMARY_INVALID: checkOutput,
  AI_OUTPUT_INVALID: checkOutput,
  WORD_FILL_INVALID: { text: "Mở lại biên bản rồi tải Word lại. Nếu vẫn lỗi, kiểm tra mẫu Word và chọn lại mẫu khi tạo biên bản." },
  AI_TIMEOUT: checkResult,
  SUMMARY_TIMEOUT: checkResult,
  SUMMARY_NETWORK_ERROR: { text: "Kiểm tra kết nối mạng, sau đó mở lại cuộc họp để xem kết quả trước khi gửi lại yêu cầu." },
  SUMMARY_DRAFT_SYNC_FAILED: { text: "Mở lại bản nháp trên đúng thiết bị đã ghi âm. Kiểm tra bản ghi phát được và thử đồng bộ lại khi mạng ổn định." },
  AI_USAGE_LIMIT: { text: "Chờ ít nhất một phút trước khi thử lại. Nếu có yêu cầu khác đang xử lý, đợi kết quả trước khi gửi thêm." },
  AI_DAILY_LIMIT: { text: "Đợi hạn mức ngày được làm mới hoặc dùng API key Gemini riêng nếu tài khoản hỗ trợ.", link: geminiSettings },
  AI_PROVIDER_LIMIT: retryLater,
  AI_UNAVAILABLE: retryLater,
  SUMMARY_START_FAILED: retryLater,
  AI_CONFIG: usePersonalKey,
  AI_SYSTEM_PAUSED: usePersonalKey,
  AI_KEY_REQUIRED: { text: "Thêm Gemini API key riêng trong Thiết lập tài khoản để tiếp tục xử lý cuộc họp mới.", link: geminiSettings },
  AI_BALANCE_EMPTY: { text: "Liên kết Gemini API key của bạn trong Thiết lập tài khoản, sau đó mở lại cuộc họp và bấm Tóm tắt lại.", link: geminiSettings },
  PERSONAL_AI_BALANCE_EMPTY: { text: "Nạp thêm số dư cho key trong Google AI Studio hoặc đổi key khác, sau đó tóm tắt lại.", link: geminiSettings },
  PERSONAL_AI_ERROR: verifyKey,
  PREMIUM_MINUTES_REQUIRED: { text: "Kiểm tra số dư và quyền sử dụng tính năng trong Thiết lập tài khoản.", link: { href: "/settings#minutes", label: "Xem số dư phút" } },
  AI_INPUT_TOO_LARGE: { text: "Rút gọn nội dung gửi hoặc chia cuộc họp thành các phần nhỏ hơn rồi thử lại." },
};

export function meetingNoticeGuidance(notice: MeetingNotice): Guidance {
  if (notice.code === "AI_SUMMARY_EMPTY") return notice.action === "full"
    ? { text: "Mở tab Nội dung và kiểm tra đã có transcript hoặc bình luận. Nếu còn đang phiên âm, chờ xử lý xong rồi tóm tắt lại." }
    : { text: "Tạo và lưu biên bản cho cuộc họp, sau đó thực hiện lại thao tác." };
  return Object.hasOwn(guidance, notice.code) ? guidance[notice.code] : retryLater;
}
