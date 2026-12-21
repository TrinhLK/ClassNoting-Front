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

## Dịch vụ trên VPS

- `ez-qwen-model.service` chạy llama.cpp ARM64 b13368 với Qwen4 ISTA-DASLab IQ3_XXS và bảng n-gram BF16, lưu trong `/home/ubuntu/qwen4-service`.
- `ez-qwen-gateway.service` dùng Python 3, PyJWT và `/etc/ez-qwen/access.env` chứa `ACCESS_ISSUER` và `ACCESS_AUDIENCE` của ứng dụng Access.
- `ez-qwen-tunnel.service` dùng cloudflared với token kết nối trong `/etc/ez-qwen/tunnel-token`; systemd cấp tệp này cho tiến trình qua `LoadCredential`.
- EzNoting lưu thông tin truy cập trong Worker Secrets. BeautiMe nhận thông tin truy cập qua `EnvironmentFile` của systemd khi khởi động dịch vụ. Các tác vụ sản phẩm cần gọi API từ backend bằng luồng trên.

Cấp hoặc thu hồi từng Service Token trong Cloudflare Dashboard. Sau khi cấp một token mới, cập nhật policy **Qwen4 apps** và backend tương ứng. Giữ giá trị token trong hệ thống quản lý secret của backend.
