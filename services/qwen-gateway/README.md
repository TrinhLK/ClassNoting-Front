# Qwen4 trên VPS Oracle

EzNoting và BeautiMe cùng gọi `https://llm.noting.io.vn/v1/chat/completions` bằng Service Token riêng. Cloudflare Access áp dụng policy **Service Auth** cho đúng hai token. Cloudflare Tunnel chuyển yêu cầu đến gateway trên `127.0.0.1:8082`. Gateway xác minh JWT của Access rồi gọi llama.cpp trên `127.0.0.1:8081`.

Mỗi backend lưu ba biến riêng.

| Biến | Giá trị |
| --- | --- |
| `QWEN_API_BASE_URL` | `https://llm.noting.io.vn/v1` |
| `QWEN_ACCESS_CLIENT_ID` | Client ID của hệ thống |
| `QWEN_ACCESS_CLIENT_SECRET` | Client Secret của hệ thống |

Khi gọi API, gửi `CF-Access-Client-Id`, `CF-Access-Client-Secret` và User-Agent mô tả ứng dụng, ví dụ `EzNoting-Qwen4/1.0`. Có thể dùng tên model `qwen4-35b-a3b`. Gateway hỗ trợ yêu cầu chat dạng văn bản, tối đa 64 KiB JSON, 32 tin nhắn và 1.024 token đầu ra. Context của llama.cpp là 8.192 token.

Gateway chạy một tác vụ suy luận và nhận tối đa hai tác vụ đợi. Yêu cầu vượt số chỗ hoặc đợi quá 15 giây nhận HTTP 429 kèm `Retry-After`. Cloudflare Access xác thực quyền của từng hệ thống, còn gateway áp dụng giới hạn tải chung.

## Định tuyến tóm tắt của EzNoting

**Qwen4 là model ưu tiên cho Live Insights và Tóm tắt lại khi Worker có `QWEN_SUMMARIES_ENABLED=true`. Gemini là dự phòng cho cả hai luồng.** Khi biến này bị tắt hoặc thiếu cấu hình Qwen4, Worker xử lý trực tiếp qua Gemini. Các tác vụ AI khác vẫn đi theo cấu hình riêng hiện có.

- Live Insights thử Qwen4 trong tối đa 35 giây. Khi endpoint lỗi, quá tải, quá hạn hoặc trả nội dung không hợp lệ, Worker gửi lại đoạn cần tóm tắt cho Gemini.
- Tóm tắt lại chia nguồn theo số byte, kể cả transcript phân trang và bình luận. Nếu nguồn vừa tối đa 4 phần Qwen4, Worker thử Qwen4 trong tổng cộng 65 giây và dùng Gemini khi lượt thử thất bại. Với transcript dài hơn, Worker thử Qwen4 cho phần đầu đồng thời gửi các phần còn lại tuần tự cho Gemini. Nếu lượt Qwen4 thất bại, Gemini xử lý thêm phần đầu. Worker ghép các phần đã kiểm tra trích dẫn theo mốc thời gian gốc và chỉ ghi biên bản sau khi hoàn thành toàn bộ các phần.
- Worker dùng hạn mức riêng cho Qwen4 để một lần gọi dự phòng không bị tính vào hạn mức Qwen4. Log `[qwen-summary]` ghi mã yêu cầu, luồng, thời gian và lý do chuyển sang Gemini. Transcript, nội dung biên bản và khóa truy cập nằm ngoài log này.
- Chạy `npm test -- tests/api/qwen-summary.test.ts` để kiểm tra hai luồng. Trước khi bật trên production, kiểm thử endpoint bằng transcript giả lập và xác nhận Cloudflare Tunnel sử dụng token kết nối hiện hành. Tắt `QWEN_SUMMARIES_ENABLED` để chuyển cả hai luồng về Gemini.

## Dịch vụ trên VPS

- `ez-qwen-model.service` chạy llama.cpp ARM64 b13368 với Qwen4 ISTA-DASLab IQ3_XXS và bảng n-gram BF16, lưu trong `/home/ubuntu/qwen4-service`.
- `ez-qwen-gateway.service` dùng Python 3, PyJWT và `/etc/ez-qwen/access.env` chứa `ACCESS_ISSUER` và `ACCESS_AUDIENCE` của ứng dụng Access.
- `ez-qwen-tunnel.service` dùng cloudflared với token kết nối trong `/etc/ez-qwen/tunnel-token`; systemd cấp tệp này cho tiến trình qua `LoadCredential`.
- EzNoting lưu thông tin truy cập trong Worker Secrets. BeautiMe nhận thông tin truy cập qua `EnvironmentFile` của systemd khi khởi động dịch vụ. Các tác vụ sản phẩm cần gọi API từ backend bằng luồng trên.

Cấp hoặc thu hồi từng Service Token trong Cloudflare Dashboard. Sau khi cấp một token mới, cập nhật policy **Qwen4 apps** và backend tương ứng. Giữ giá trị token trong hệ thống quản lý secret của backend.
