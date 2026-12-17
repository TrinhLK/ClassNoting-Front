export const BOT_WAITING_ROOM_TIMEOUT_SECONDS = 180;

export function botFailureMessage(code: unknown): string {
    switch (code) {
        case "EXITING_MEETING_BEFORE_RECORD":
            return "Bot đã dừng trước khi bắt đầu ghi âm.";
        case "TIMEOUT_WAITING_TO_START":
        case "waiting_room_timeout":
            return "Bot đã hết thời gian chờ vào phòng. Hãy nhờ chủ trì kiểm tra yêu cầu tham gia trên Google Meet.";
        case "BOT_NOT_ACCEPTED":
        case "BOT_REJECTED_BY_GOOGLE":
        case "bot_rejected":
            return "Google Meet chưa cho bot vào phòng. Hãy nhờ chủ trì kiểm tra quyền truy cập hoặc mời tài khoản Google của bot.";
        case "MEET_LOGIN_REQUIRED":
        case "LOGIN_REQUIRED":
            return "Phòng yêu cầu đăng nhập Google. Hãy dùng tài khoản Google đã liên kết và được phép vào phòng.";
        case "MEET_LOGIN_UNAVAILABLE":
        case "MEET_LOGIN_FAILED_SAML_REJECTED":
        case "MEET_LOGIN_FAILED_TIMEOUT":
            return "Bot chưa dùng được tài khoản Google đã liên kết. Hãy kiểm tra cấu hình đăng nhập của bot.";
        case "BOT_ALREADY_EXISTS":
            return "Đã có bot được gửi đến cuộc họp này.";
        case "INVALID_MEETING_URL":
        case "CANNOT_JOIN_MEETING":
        case "invalid_meeting_url":
            return "Bot không mở được phòng Google Meet. Hãy kiểm tra lại link và quyền truy cập.";
        default:
            return "Bot gặp lỗi khi tham gia hoặc ghi âm cuộc họp.";
    }
}
