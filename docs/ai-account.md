# Phút ghi âm, MoMo và Gemini API key

Trang `/settings#minutes` hiển thị số dư và yêu cầu thanh toán. Trang `/settings#gemini` cấu hình key riêng.

- Mỗi tài khoản thông thường bắt đầu với 600 phút tặng. EzNoting trừ phút tặng trước phút mua. Thời gian tạm dừng được loại khỏi số phút đã dùng.
- Máy chủ cấp một quyền ghi tại một thời điểm cho mỗi UID. Trình ghi web gia hạn quyền mỗi 25 giây. Nếu mất kết nối, quyền cuối có thời hạn tối đa 90 giây. Trình ghi chạy Dừng & Lưu khi hết số dư hoặc hết quyền ghi.
- Có cảnh báo ở mốc còn khoảng 60 phút. Web và extension 0.5 dùng chung trình ghi.
- Tài khoản còn ít nhất 10 phút tổng cộng (phút tặng và phút mua) hoặc được cấp không giới hạn có thể dùng Live Insight, tóm tắt, tải xuống và chia sẻ. Điều kiện áp dụng cả cuộc họp cũ. AI xác minh số dư và quyền sở hữu cuộc họp trước khi gọi key hệ thống hoặc key riêng.
- Số lượt cũ được giữ làm lịch sử. Quyền không giới hạn cũ tiếp tục có hiệu lực trừ khi quản trị viên thay đổi trong trang quản lý phút.

## MoMo và cấp phút

- Cấu hình máy chủ dùng `MOMO_PAYMENT_PHONE` và `MOMO_PAYMENT_NAME`. Gói 600 phút có giá 60.000đ.
- Trong `/admin`, mở **Mã QR nhận tiền MoMo** để lưu ảnh VietQR PNG hoặc JPG tải từ ví đã cấu hình. Trang mua phút tạo QR theo đơn từ thông tin nhận trong ảnh gốc, kèm 60.000đ và mã EZN riêng. Kiểm tra màn hình chuyển khoản trong ứng dụng thanh toán trước khi xác nhận. Nếu ứng dụng bỏ trống nội dung, người mua có thể sao chép mã đối soát.
- Tài khoản tạo mã yêu cầu trong Thiết lập tài khoản, chuyển đúng số tiền và mã nội dung trong MoMo. Mỗi tài khoản có tối đa một yêu cầu chưa đối soát.
- Quản trị viên tìm tài khoản ở `/admin`, đối chiếu số tiền và nội dung trong lịch sử MoMo, nhập mã giao dịch và xác nhận. Mã giao dịch được chốt cùng việc cộng phút trong một transaction.
- Người mua có thể báo đã chuyển tiền bằng mã giao dịch của đơn. Trong **Đơn mua phút qua MoMo**, quản trị viên xem tài khoản, mã EZN, mã giao dịch khách báo và lịch sử đơn đã duyệt. Có thể duyệt từng đơn, chọn nhiều đơn hoặc chọn tất cả đơn có mã hợp lệ sau khi kiểm tra các khoản đã thực nhận.
- Trang quản trị hỗ trợ cấp gói 600 phút thủ công và bật/tắt không giới hạn. Khi tắt không giới hạn, tài khoản trở lại số dư hữu hạn. Các thao tác được ghi nhật ký.
- `server_minute_accounts`, `server_minute_orders` và `server_momo_receipts` chỉ dành cho Admin SDK. Các API phút lấy UID từ Firebase ID token. Quản trị viên gọi `PATCH /api/admin/accounts/<uid>/minutes`.

## Bảo mật và vận hành

### Cổng MoMo for Business

- Đặt `MOMO_MERCHANT_MODE` là `sandbox` hoặc `production`, cùng `MOMO_MERCHANT_PARTNER_CODE`, `MOMO_MERCHANT_ACCESS_KEY`, `MOMO_MERCHANT_SECRET_KEY` và `MOMO_MERCHANT_ORIGIN` là origin HTTPS của EzNoting. Lưu các giá trị do M4B cấp trong Cloudflare Worker Secrets. Tách cấu hình Test và Production; chạy Test trên môi trường riêng khi đã phục vụ giao dịch thật.
- Trong chế độ Test, tài khoản quản trị mở **Thiết lập → Phút ghi âm → Kiểm thử cổng MoMo** để tạo đơn rồi mở MoMo Test. Kết quả chỉ lưu trong các collection `server_momo_sandbox_*`. Sau khi được mở quyền Production, cấu hình bộ khóa thật và chọn `production` để dùng cổng cho đơn mới. Đơn VietQR cá nhân đang chờ vẫn được đối soát theo luồng cũ.
- `POST /api/payments/momo/ipn` nhận IPN có chữ ký. Đơn Production thành công được ghi vào `server_momo_receipts` cùng lúc với việc cộng số phút và ghi nhật ký. Nút **Kiểm tra thanh toán** gọi API tra cứu MoMo đối với đơn đang chờ. Trang thanh toán dùng `payUrl` của MoMo.

- Tất cả yêu cầu AI và thiết lập cần Firebase ID token. UID được lấy từ token, không từ body. Luồng AI kiểm tra quyền sở hữu meeting, live hoặc extension session trên máy chủ.
- `server_ai_keys/<uid>` và `server_ai_usage/<uid>` là collection cấp gốc chỉ Admin SDK truy cập. Rules production đã kiểm tra chỉ cho phép các collection được nêu rõ, không có wildcard cấp quyền cho hai collection này. Không chuyển chúng vào nhánh `users` có quyền client ghi.
- Key mã hóa AES-256-GCM, IV ngẫu nhiên 12 byte; UID làm authenticated additional data để không thể chuyển ciphertext giữa tài khoản. GET thiết lập key trả trạng thái và suffix bốn ký tự, cùng metadata hạn mức cũ để hỗ trợ bản web trước.
- Dùng `GEMINI_KEY_ENCRYPTION_SECRET` nếu được cấu hình (ít nhất 32 ký tự ngẫu nhiên). Nếu chưa có, HKDF-SHA256 dẫn xuất khóa theo purpose riêng từ private key service account hiện hữu. Tuyệt đối không dùng API key chung làm khóa mã hóa.
- Trước khi đổi service-account private key đang làm nguồn dẫn xuất, cần di chuyển key đã lưu sang một encryption secret ổn định hoặc yêu cầu người dùng nhập lại. Đổi encryption secret trực tiếp cũng làm ciphertext cũ không giải mã được. Không ghi giá trị secret/key vào log.
- Endpoint kiểm tra key chỉ gửi prompt cố định `Reply OK.` tới Google (tối đa 256 output tokens), không dùng transcript. Key mới chỉ thay thế sau khi kiểm tra thành công. Người dùng xác nhận project có Cloud Billing đang hoạt động cho nội dung cuộc họp. Xác nhận này không phải kết quả tự dò billing từ API key.
- Lỗi upstream không trả raw response body hay thông tin credential cho client. Log chỉ chứa metadata request/model/usage; tag SHA256 rút gọn của key hệ thống hỗ trợ đối chiếu cấu hình production mà không đọc secret write-only.
- Không đưa key vào extension, localStorage, Firestore client hay file Git. Xóa key ngừng dùng ở yêu cầu mới, không hủy lệnh đang chạy.

Chính sách nhà cung cấp: https://ai.google.dev/gemini-api/terms. Chrome Store không có trường hỏi billing Gemini; việc khai báo Limited Use vẫn cần xét cả các nhà cung cấp xử lý dữ liệu mà extension thu được.


## Quản trị hệ thống

- Tài khoản được chỉ định: `trinhlk.vnu@gmail.com`, UID `3DiIdasz33YD30R69VFjPJdb9S83`. Tab `/admin` chỉ hiện khi UID + email + emailVerified khớp. Server kiểm tra ID token với `checkRevoked=true`, đối chiếu bản ghi Firebase Auth hiện tại, email đã xác thực, provider Google và trạng thái không bị vô hiệu hóa. Không đọc quyền quản trị từ Firestore client, body hoặc email header.
- Tài khoản quản trị có phút không giới hạn mặc định. Key riêng vẫn được ưu tiên theo lựa chọn của người dùng.
- API `/api/admin/accounts` hỗ trợ phân trang Firebase Auth và tìm theo email chính xác. Metadata gồm tình trạng tài khoản, mốc hoạt động, số dư phút và yêu cầu mua đang chờ. Dữ liệu key trả về chỉ cho biết đã gắn key.
- Danh sách quản trị tải tối đa 25 tài khoản mỗi trang. Tìm theo tên và bộ lọc trạng thái áp dụng cho trang hiện tại. Tra cứu email đầy đủ hoặc mã EZN chính xác trên toàn hệ thống.
- `server_admin_audit/<id>` và `server_account_activity/<uid>` do máy chủ ghi. Hoạt động 7 ngày dựa trên mốc truy cập, đăng nhập và sử dụng gần nhất.
- Khi xóa tài khoản theo quy trình quyền riêng tư, cần dọn dữ liệu phút, đơn MoMo và nhật ký theo quy định lưu trữ đối soát. Dữ liệu lượt AI cũ còn có thể có subcollection receipts cần xử lý riêng.

## Tóm tắt lại và Live Insight

- Tóm tắt lại dùng toàn bộ transcript đã lưu và chat liên kết của cuộc họp. Chủ phiên live cũng có thể chọn mẫu khi tạo biên bản từ transcript phiên đó. Máy chủ xác minh chủ sở hữu và phiên bản mẫu. Cờ `quick` của trình duyệt cũ không còn hiệu lực.
- Máy chủ xử lý lần lượt các phần, kiểm tra trích dẫn và ghép theo đề mục. Chỉ lưu sau khi xử lý hết nguồn. Nếu lỗi, biên bản trước được giữ lại. Cần giữ tab mở khi chạy. Giới hạn thời gian và dung lượng vẫn áp dụng.
- Ghi âm và extension gom lời mới theo nhịp 30 giây, bỏ qua khoảng lặng. Gửi kèm tối đa ba cập nhật gần nhất trong 360 ký tự, ưu tiên bản mới nhất. Mỗi phiên chỉ gửi một lượt tại một thời điểm. Nếu dịch vụ bận, giữ đoạn chờ để thử lại theo thời gian dịch vụ cho phép.
- Live Insight và Tóm tắt lại gọi trực tiếp Gemini trên Worker ez-noting (`QWEN_SUMMARIES_ENABLED=false`). Hạn mức mỗi tài khoản trên Worker là 2 triệu đơn vị mỗi ngày (`GEMINI_ACCOUNT_DAILY_UNITS=2000000`). Giữ giới hạn hai lượt tóm tắt lại bằng Gemini cho mỗi cuộc họp.
