# EzNoting Extension — Ghi chú cuộc họp tự động

Chrome extension (Manifest V3) tự phát hiện phòng họp **Google Meet** đang mở,
thu roster + chat + captions + audio tab, gán tên người nói thật bằng
`resolveSpeakerName` (port từ `app/lib/realtime-protocol.ts`), đẩy về backend
`/api/extension/*` để xem live trên dashboard và kết xuất biên bản.

## 1. Cài dev (load unpacked)

1. Mở `chrome://extensions` → bật **Developer mode** → **Load unpacked** → chọn thư mục `extension/`.
2. Ghi lại **Extension ID** (vd `abcdefg...`).
3. Web app: đặt env `NEXT_PUBLIC_EXTENSION_ID=<id>` rồi chạy lại Next.js
   (để `ExtensionBridge` đẩy Firebase ID Token sang extension).
4. Đăng nhập EzNoting trong cùng profile Chrome, tải lại web để chuyển token
   sang extension (refresh mỗi 50 phút). Nếu cần đổi địa chỉ app, dùng Cài đặt nâng cao.
5. Trong tab Meet, bật CC, mở People/Chat, mở popup → **Bắt đầu tab này**.
   Tùy chọn tự động đồng bộ bắt đầu thu thông tin khi bạn vào phòng Meet.

## 2. Firestore rules (bắt buộc — rules quản lý trên Firebase Console)

Web app đọc `ext_sessions` bằng client SDK (banner dashboard + trang `/ext/[id]`),
ghi bởi Admin SDK từ API. Thêm rule:

```
match /ext_sessions/{sessionId} {
  allow read: if request.auth != null && resource.data.ownerUid == request.auth.uid;
  allow write: if false; // chỉ backend (Admin SDK) được ghi
}
match /meeting_bots/{botId} {
  allow read: if request.auth != null;
  allow write: if false;
}
```

## 3. Luồng hoạt động

1. Vào URL Google Meet → content script báo `CN_MEETING_STATE` → background tạo/tái dùng
   session (`POST /api/extension/session`) → badge `REC`.
2. Content script scrape roster (5s), chat + captions (MutationObserver),
   active-speaker (500ms) → batch 2s → `POST /api/extension/events`.
3. Bấm **Bắt đầu tab này** để mở trang ghi âm EzNoting và tự động thu âm thanh
   của tab Meet. Trang ghi âm gửi audio cho STT và giữ bản ghi để lưu.
4. Bấm **Kết thúc & kết xuất** hoặc **Dừng & Lưu** trên web. Extension đồng bộ
   lượt chat và điểm danh cuối, rồi trang ghi âm lưu audio và transcript vào
   cùng phiên qua `POST /api/extension/recording`.

## 4. Xử lý sự cố nhanh (troubleshooting)

- Đổi manifest mà Reload không nhận (site access cũ): gỡ Remove rồi Load unpacked
  lại — Chrome đôi khi không áp quyền host mới khi chỉ Reload.
- Nút Bắt đầu bị khóa 1 lúc là bình thường (chống nháy đúp tạo trùng phiên).

- Popup báo lỗi kèm HTTP status: `401` → token hết hạn (mở web app, F5 tab web);
  `400` → tab không phải link Meet; `429` → đợi 1 phút; `5xx` → kiểm tra máy chủ EzNoting;
  `network` → kiểm tra mạng + Reload extension ở `chrome://extensions` (nhận host_permissions).
- Console báo CORS/preflight: 99% là chưa Reload extension sau khi sửa manifest.
- Popup hiện "Không có" dù dashboard có phiên live: service worker vừa restart
  (MV3) — heartbeat 15s từ tab Meet sẽ tự gắn lại, hoặc bấm "Bắt đầu tab này".
- Badge `?` màu cam: quá ~3 phút không đọc được roster/chat/caption → mở panel
  People trong Meet nếu ô người nói chưa hiện. Phụ đề là tùy chọn; mở Chat nếu muốn đồng bộ tin nhắn.
- Số liệu rác (chat "chat_bubble", caption "closed_caption_off"): đã lọc ở
  `platforms.js` (blocklist + bỏ node trong button/menu); nếu Meet đổi DOM và rác
  quay lại, báo lại kèm screenshot để bổ sung selector.

## 5. Giới hạn đã biết

- Chỉ phủ **Google Meet trên trình duyệt Chrome** (Zoom/MS Teams đã loại khỏi sản phẩm).
- Chrome cấp quyền thu âm tab sau khi người dùng bấm **Bắt đầu tab này**.
  Luồng này thu âm thanh phát từ tab Meet. Chế độ Mic + Tab Audio trên web hỗ trợ thêm mic.
- Selector DOM của Meet đổi theo thời gian: `platforms.js` nhiều lớp
  fallback + heartbeat báo `chatPanel/captionPanel/rosterCount` để phát hiện sớm.
- Captions tắt → tên người nói kém chính xác hơn (còn active-speaker + nối prev);
  extension không tự bật được CC, user bật tay trong phòng họp.

## 6. Bộ phát hành Chrome Web Store

- Chạy `python3 scripts/package-extension.py` từ gốc repo. ZIP và SHA-256 ở
  `artifacts/chrome-web-store/`; thư mục này không đưa vào Git.
- ZIP chỉ cấp quyền host cho Google Meet và `noting.io.vn`. Địa chỉ web cũ
  trong cài đặt đã đồng bộ tự động được thay bằng máy chủ mặc định khi sử dụng.
- Bản 0.4.6 không xin quyền `tabs`; host Meet và `activeTab` cung cấp quyền đọc
  metadata cần thiết cho các tab thuộc phạm vi tính năng.
- ID được Store cấp: `dgiijpohmfieghplibimafomgajafmfl`. Web hỗ trợ ID Store và ID dev
  trong `NEXT_PUBLIC_EXTENSION_ID` để giữ cầu đăng nhập khi phát hành.
- Hồ sơ: [mô tả và khai báo quyền](../docs/chrome-web-store/listing.vi.md).
- Hướng dẫn công khai: `https://noting.io.vn/extension`;
  quyền riêng tư: `https://noting.io.vn/privacy`.
- Chỉ bật `EXTENSION_STORE_PUBLISHED` trong `app/lib/extension-config.ts` sau khi
  kiểm tra trang Store thực sự công khai. Tải ZIP lên hoặc gửi duyệt chưa phải là đã publish.

## Speaker attribution v0.3

Xem [triển khai, cấu hình và giới hạn tích hợp](../docs/speaker-attribution/README.md). Tài liệu này thay thế mô tả cũ về giao thức audio và gán người nói.

Extension `0.3.6` có popup một thao tác: mở extension và bấm **Bắt đầu tab này** để tạo phiên và thu âm tab hiện tại. Cú bấm thủ công là xác nhận chỉ cho tab đó; tự động ghi khi mở Meet vẫn cần bật riêng trong **Cài đặt nâng cao**. Đăng nhập EzNoting vẫn cần thiết để lưu biên bản. Các thao tác đổi tên, cấp quyền mic, danh sách phiên và chẩn đoán nằm trong phần nâng cao. Icon extension là sổ ghi chú, đồng bộ với icon web; bộ nhận dạng chat bỏ thông báo hệ thống nằm chung hàng với bubble.

Trạng thái diarization của server, số người Meet đọc được và active-speaker gần nhất nằm trong phần chẩn đoán. Khi chữ vẫn về nhưng status báo `diarization tắt`, server đang chạy nhưng thiếu model/env; khi roster là `0`, bấm **Chẩn đoán tab Meet** để xem selectors `roster:*` và `speaker:active`.

Trên trang `/ext/[sessionId]`, chủ phiên bấm **Chia sẻ live** để copy link chỉ đọc. Người nhận không cần tài khoản hay tham gia cuộc họp; link cho phép xem transcript, người nói và chat khi phiên còn live. Khóa truy cập nằm trong URL fragment, server chỉ lưu hash, và API công khai không trả audio, link họp hoặc thông tin nội bộ của chủ phiên.

Audio tab vẫn luôn được thu; mic thiết bị chỉ mở khi toolbar Meet xác nhận mic đang bật. Khi mic Meet tắt hoặc trạng thái chưa đọc được, luồng mic extension không được mở/đưa vào ASR. Sau khi cập nhật cần kết thúc phiên cũ, reload extension và tải lại tab Meet để offscreen document cũ được thay thế.

### Bản 0.3.14 — kiểm tra trên Google Chrome ngày 20/10/2026

- Đọc tên trên tile Meet hiện tại; chat lấy bubble thay vì nút ghim có cùng `data-message-id`, lấy nội dung riêng và tên ở header của nhóm tin.
- Tin của chính mình chỉ được nhận khi có dấu hiệu bubble của Meet (`chmVPb`); không suy ra người gửi chỉ vì thiếu tên. Ưu tiên tên Meet khi avatar trong phụ đề “You” khớp duy nhất với tile.
- Một content collector cho mỗi tab; roster/chat được quét khi nhận session, ID chat ổn định giúp backend không nhân bản khi F5.
- Phụ đề đọc tên và lời từ cùng một hàng, bỏ nút “Jump to bottom”. Mic chỉ dùng phụ đề “You” làm bằng chứng tên; audio tab chỉ dùng bằng chứng phía người khác. Danh tính dựa riêng phụ đề vẫn được đánh dấu chưa xác nhận.
- Metadata người nói được cập nhật trong lúc phụ đề đang phát triển, không chờ người nói ngừng. Khi chuyển tab, bộ đọc cũng kiểm tra nút mic/phụ đề trong cửa sổ document PiP của Meet.
- Khởi động thủ công lấy nền tảng từ phản hồi API để không khóa nhầm mic Meet khi popup không truyền `provider`.
- Kiểm tra handshake ASR thực tế trả `protocol: 2, diarization: false`. Thu chữ và gán tên theo Meet không đồng nghĩa server đã phân biệt giọng. Muốn kiểm chứng diarization cần nạp model trên server theo tài liệu speaker-attribution.

## 0.4.0 — đoạn theo tài khoản Meet

- Cùng tài khoản: gom đoạn sau năm nhịp ngắt VAD, mỗi nhịp im lặng ít nhất 1 giây. Đổi tài khoản mở đoạn mới ngay khi có kết quả nhận dạng.
- Server cần trả `segmentation: {boundary_events: true, pause_seconds: 1}`; popup báo rõ khi server chưa hỗ trợ. Chữ vẫn gửi từng gói, không đợi đủ năm nhịp.
- `ready.model` báo model thực tế server đã chọn. Không tự đổi model ASR của ghi âm web.
- Không có chức năng cảnh báo mic. Khi thiếu bằng chứng tài khoản, vẫn hiển thị chưa xác định.

0.4.1 sửa khởi động collector khi Meet đổi từ `/new` sang mã phòng mà không tải lại trang.

0.4.2 lọc tên nút giao diện khỏi roster; khớp phần mở đầu với phụ đề đến chậm khi văn bản trùng, chỉ có một tài khoản phù hợp và không có người nói cạnh tranh. Trạng thái suy luận vẫn là đang xác minh.

0.4.3 gắn mic cục bộ với tài khoản Meet đã được xác nhận duy nhất, kể cả khi phụ đề đến muộn. Server mới chỉ đưa audio có tiếng nói vào ASR, giữ đệm 2 giây trước VAD để tránh mất đầu câu; nút ghi âm trang chủ giữ hành vi cũ.

0.4.4 ưu tiên roster có participant ID của Meet; không bổ sung tên từ nút điều khiển People khi đã có danh tính gốc. Server đã kiểm tra lại đệm đầu lời nói 2 giây bằng audio của phiên Chrome.

## 0.4.8: tài khoản Meet và STT Việt/Anh

- Bắt đầu ghi sẽ bật phụ đề Meet nếu nút đang ở trạng thái bật phụ đề; không bấm lại nút tắt phụ đề.
- Mic chỉ lấy tên/ID từ dữ liệu tài khoản Meet đã xác nhận, không suy từ chủ tài khoản web. Audio tab vẫn cần tín hiệu người phát biểu hoặc phụ đề; không gán mic cho người đang nói từ xa.
- Khi server trả nhãn giọng, liên kết giọng với tài khoản chỉ sau ít nhất 3 giây bằng chứng từ Meet trong cùng phiên; có bằng chứng mâu thuẫn thì bỏ liên kết.
- WebSocket yêu cầu `language=auto`. Server dùng Whisper Tiny INT8 để nhận diện ngôn ngữ audio, chọn Gipformer tiếng Việt hoặc English Zipformer cho từng đoạn; vẫn giữ mốc âm thanh và sự kiện ngắt đoạn. Đoạn quá ngắn giữ ngôn ngữ gần nhất; không coi mọi ngôn ngữ khác tiếng Việt là tiếng Anh.
- Popup báo khả năng nhận diện ngôn ngữ và ngôn ngữ đang dùng riêng cho mic/tab. Server cũ chưa hỗ trợ tự nhận diện sẽ có thông báo rõ.

### 0.4.9 — cấu trúc Meet hiện tại

Đọc nhãn `(You)` riêng trong danh sách người tham gia và ô tự xem có cả nút Reframe + Backgrounds and effects. Đối chiếu trực tiếp DOM Meet ngày 24/10/2026 xác nhận tên + participant ID khi mở hoặc đóng danh sách.

### 0.4.10 — không yêu cầu phụ đề để đọc tín hiệu người nói

Không tự bật phụ đề. Đọc chỉ báo mức âm lượng trên ô Meet/danh sách người tham gia, gắn native participant ID và giữ các khoảng phát âm đồng thời. Phụ đề, nếu người dùng bật, vẫn là nguồn đối chiếu bổ sung. Người không có ô hoặc chỉ báo được render có thể chưa xác định; mức âm lượng không chứng minh đó là lời nói thay vì tạp âm. Chat của chính người ghi dùng tên Meet trực tiếp, không phụ thuộc phụ đề hay tài khoản web. Khung chat cần được Meet render để đọc tin nhắn.

### 0.4.11 — báo cáo người tham gia

- Lưu danh sách tài khoản và nhịp quan sát có mặt mỗi 5 giây từ lúc bắt đầu ghi.
- Trong biên bản trên web, chọn Tải xuống → Người tham gia (.xlsx): tổng hợp, thời gian có mặt, tin nhắn, phát biểu.
- Thời gian là tổng khoảng quan sát liên tục, không phải lịch sử điểm danh chính thức của Google Meet. Mở danh sách người tham gia giúp tăng độ phủ khi các ô bị ẩn. Khoảng mất quan sát không được cộng; biên bản cũ ghi Không có dữ liệu. ID đổi khi vào lại và người trùng tên không tự gộp.

## 0.7.0: bắt đầu và kết xuất không cần thao tác trên web

- **Bắt đầu tab này** khi extension chưa có đăng nhập (ví dụ vừa khởi động lại Chrome) hoặc token hết hạn: extension mở web, chờ `ExtensionBridge` gửi token (hoặc người dùng đăng nhập trong 10 phút), rồi tự mở `/live` ngay trong trang đó và ghi đúng tab Meet đã chọn. Đóng trang web là hủy yêu cầu.
- **Kết thúc & kết xuất** luôn dừng và lưu bản ghi trên web, kể cả khi chat/điểm danh cuối không gửi được; popup sẽ báo phần chưa đồng bộ.
- Phiên đã bị máy chủ đóng (404/409) không còn chặn việc dừng; lần bắt đầu sau tạo phiên mới.
- Web gửi token còn hạn ít nhất 15 phút, kiểm tra lại mỗi 10 phút, nên cuộc họp dài hơn 1 giờ không mất đăng nhập. Phần này cũng có tác dụng với bản 0.6.0.
