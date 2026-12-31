# CLAUDE.md — Project Instructions (ClassNoting / EzNoting)

> Áp dụng cho 3 repo trong `~/Documents`: `ClassNoting-Front`, `ClassNoting-Realtime-Server`, `ClassNoting-File-Processing`.
> Chỗ đánh dấu **(phỏng đoán)** hoặc **(cần xác nhận)** là suy ra từ code, chưa được chủ dự án xác nhận.

## 1. Tổng quan dự án
- Tên: ClassNoting (tên sản phẩm: EzNoting, domain `noting.io.vn`; package npm vẫn tên `demo-meet`).
- Mục tiêu: ghi âm / upload buổi học, cuộc họp → phiên âm realtime và offline (Việt, Anh) có tách người nói → chỉnh sửa transcript, tóm tắt AI, biên bản, xuất DOCX/PDF, chia sẻ. Dành cho **cả sinh viên và giảng viên**. Có Chrome extension ghi âm Google Meet.
- Môi trường:
  - Local: **Docker Compose** (`ClassNoting-Front/docker-compose.yml`: web :3000 + ASR realtime :6006, File-Processing là profile tùy chọn). Có thể chạy `npm run dev` trực tiếp nếu không cần ASR.
  - Production hiện tại: web + API chạy trên **Cloudflare Workers** (`https://noting.io.vn`, worker `ez-noting`).
  - Production đang chuyển: container Next.js trên **VPS** (`ez.noting.io.vn`, Docker Compose + Caddy theo `docs/deployment/ez-noting-migration.md`), chưa triển khai.
  - LLM Qwen4 chạy trên **VPS Oracle** (`llm.noting.io.vn`). ASR offline chạy trên **RunPod Serverless**.

## 2. Stack
| Lớp | Công nghệ | Phiên bản |
|---|---|---|
| Frontend + API | Next.js App Router (build cho Workers bằng vinext/Vite), React, TypeScript, Tailwind CSS | next ^16.0.7, react ^19.3.1, TS ^5, tailwind ^4, vite ^8, vinext ^1.4 |
| Editor / UI | TipTap 3, lucide-react, sonner, driver.js | |
| ASR realtime | Python WebSocket server, sherpa-onnx Zipformer (Việt/Anh), Silero VAD, diarization | Python 3.11 (Docker), sherpa-onnx >=1.12.26 |
| ASR offline (file) | RunPod Serverless `handler.py` (prod), FastAPI `main.py` (dev), Zipformer + Pyannote/diarize + FFmpeg | Python 3.11, pyannote-audio 4.0.2, PyTorch 2.4 CUDA 12.4 |
| Database / Storage | Firebase Firestore + Firebase Storage (Admin SDK phía server) | firebase ^12.7, firebase-admin ^13.10 |
| Cache client | IndexedDB (draft offline) | |
| AI tóm tắt | Tóm tắt lại: OpenAI GPT-6 Luna (`app/lib/openai-summary.ts`), tự chuyển sang Gemini khi lỗi hoặc thiếu `OPENAI_API_KEY`; người dùng có Gemini key riêng luôn dùng Gemini. Live Insight: Gemini. Qwen4 trên VPS hiện tắt. | |
| Reverse proxy / tunnel | Cloudflare (DNS, Workers, Tunnel, Access); Caddy dự kiến cho VPS | |
| Auth | Firebase Authentication với Google OAuth; OAuth client riêng cho Google Drive import | |
| Thanh toán / khác | MoMo, Gmail SMTP (nodemailer), MeetingBaaS (bot vào Meet) | |
| Hạ tầng | Wrangler (Workers), Docker (Dockerfile mỗi repo), systemd trên VPS Qwen | wrangler ^4.158 |
| Test | Vitest 4 + Testing Library + MSW + happy-dom; Playwright e2e | |

## 3. Topology
```
browser / Chrome extension
  → noting.io.vn (Cloudflare Worker ez-noting: trang + /api/*)
        → Firebase Auth / Firestore / Storage
        → RunPod Serverless (ClassNoting-File-Processing) qua /api/transcription
        → llm.noting.io.vn (Cloudflare Access → gateway :8082 → llama.cpp :8081, VPS Oracle)
        → Google Gemini, Gmail SMTP, MoMo, MeetingBaaS, Google Drive API
  → wss://asr.noting.io.vn  (ClassNoting-Realtime-Server :6006, qua Cloudflare Tunnel)
     wss://asr-live.noting.io.vn (extension)
```
- Browser nói chuyện **trực tiếp** với ASR realtime qua WebSocket, không qua Worker.
- Docker Compose local: 3 repo phải nằm cạnh nhau trong cùng thư mục cha. Service gọi nhau bằng **tên service** (`asr:6006`), nhưng URL mà **trình duyệt** dùng phải là `localhost` (trình duyệt chạy trên host).
- Cổng local: Next dev `3000` (`npm run dev`), `6789` (`npm run dev:local`), vinext `3001`; ASR realtime `6006`; FastAPI file-processing: xem README repo đó.
- Container web (VPS) nghe `0.0.0.0:3000`, đặt proxy HTTPS phía trước.

## 4. Lệnh thường dùng
```bash
# Docker Compose (chạy trong ClassNoting-Front)
docker compose up -d --wait               # web + asr
docker compose logs -f asr                # xem log 1 service
docker compose --profile file-processing up -d   # thêm ASR offline (nặng)
docker compose down                       # thêm -v để xóa cache model/node_modules

# ClassNoting-Front (npm, Node 22.12+, xem .nvmrc)
npm ci
npm run dev                   # Next dev + mở Chrome, cổng 3000
npm run dev:local             # cổng 6789, APP_URL=localhost:6789
npm run lint
npm run format          # Prettier (format:check để chỉ kiểm tra)
npm test                      # Vitest
npm run test:e2e              # Playwright
npm run typecheck:cloudflare
npm run build:cloudflare && npm run deploy:cloudflare   # deploy production (cần xác nhận trước)
docker build -t ez-noting --build-arg NEXT_PUBLIC_...=... .   # image cho VPS

# ClassNoting-Realtime-Server
python server.py              # ws://0.0.0.0:6006, ?language=vi|en|auto
docker build -t asr-realtime . && docker run -p 6006:6006 asr-realtime
# test: xem skill eznoting-ops (test_mic_client*.py và test_ws_remote.py mở mic thật)
ruff check . && ruff format . # lint + format (cả 2 repo Python, cấu hình ở ruff.toml)

# ClassNoting-File-Processing
uvicorn main:app --reload     # dev local (phỏng đoán lệnh, xem README)
```

## 5. Cấu hình & bí mật
- Front: biến nằm ở `.env.local` (Next) và `.dev.vars` (Wrangler local); production dùng **Cloudflare Worker Secrets**. Mẫu đầy đủ ở `.env.example` (chỉ tên biến, không giá trị thật; luôn cập nhật khi thêm biến). Docker Compose đọc `.env.local`.
- Biến server chính: `FIREBASE_SERVICE_ACCOUNT_KEY`, `GEMINI_KEY_ENCRYPTION_SECRET`, `GOOGLE_AI_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_CLIENT_ID/SECRET/REDIRECT_URI`, `RUNPOD_API_KEY`, `RUNPOD_ENDPOINT_ID`, `QWEN_API_BASE_URL`, `QWEN_ACCESS_CLIENT_ID/SECRET`, `QWEN_SUMMARIES_ENABLED`, `EMAIL_USER/PASS`, `MOMO_*`, `MEETINGBAAS_*`, `MEETING_RELAY_*`, `OPEN_CODE_GO_API_KEY`, `GEMINI_*_DAILY_UNITS`, `GEMINI_SYSTEM_DISABLED`.
- Biến public (nhúng vào bundle lúc **build**, đổi phải build lại): `NEXT_PUBLIC_FIREBASE_*`, `NEXT_PUBLIC_MEASUREMENT_ID`, `NEXT_PUBLIC_REALTIME_PROCESSING_SERVER`, `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_BASE_URL`, `NEXT_PUBLIC_EXTENSION_ID`. Không bao giờ đặt secret dưới tiền tố `NEXT_PUBLIC_`.
- **Không đổi** `GEMINI_KEY_ENCRYPTION_SECRET` / service account: Gemini key người dùng đã lưu cần key cũ để giải mã.
- ASR realtime: `PORT`, `ASR_HOST`, `CLOUDFLARE_TUNNEL_TOKEN`, `DIARIZATION_THRESHOLD`, `DIARIZATION_MARGIN`. File-processing: `HF_TOKEN` (RunPod env).
- `.env*`, `.dev.vars*`, key, cert KHÔNG commit. App nên validate config lúc khởi động và báo rõ nếu thiếu (hiện chưa có).

## 6. Quy ước code
- Front: `app/` (App Router: `api/` route handler, `components/`, `hooks/`, `lib/`, `context/`, `types/`, các trang), `extension/` (Chrome extension), `services/qwen-gateway/` (gateway + systemd cho VPS), `scripts/`, `tests/` (`unit`, `api`, `components`, `hooks`, `lib`, `e2e`), `docs/`.
- Package manager: **npm** (có `package-lock.json`); không trộn yarn/pnpm.
- Lint: ESLint 9 + `eslint-config-next` + `eslint-config-prettier`. Format: Prettier (`.prettierrc.json`, printWidth 100). Code cũ **chưa được format hàng loạt**: chỉ format file mình sửa, không chạy `npm run format` toàn repo trong cùng commit với thay đổi logic.
- Python: ruff (`ruff.toml`, target py311). Code cũ còn nhiều lỗi ruff: chỉ sửa trong file đang đụng tới.
- Node 22.12+ (`.nvmrc`, `engines`).
- Chạy `npm run lint` và `npm test` (hoặc test liên quan) trước khi kết thúc thay đổi ở Front.
- Firestore trên Workers dùng `@ljoukov/firebase-admin-cloudflare` (chỉ một phần API): kiểm tra hỗ trợ trước khi dùng method Firestore mới.
- Mọi client gọi ra ngoài (RunPod, Qwen, Gemini, SMTP) phải có timeout, retry có backoff chỉ với thao tác idempotent.
- Mỗi service nên có `/health` và `/ready` (ASR realtime hiện chỉ có healthcheck TCP).
- Log không chứa transcript, nội dung biên bản hay khóa truy cập (theo quy ước log `[qwen-summary]`).

## 7. Cách Claude làm việc trong dự án này
1. Trước khi sửa hạ tầng/kết nối: đọc `wrangler.jsonc`, `Dockerfile`, `next.config.ts`, `vite.config.ts`, `docs/deployment/*`, `.env.local` (chỉ tên biến), rồi nêu ngắn kế hoạch.
2. Thay đổi nhỏ, từng bước; sau mỗi bước chạy được và kiểm chứng được.
3. Khi kết thúc, luôn ghi: file đã đổi, biến môi trường mới, lệnh để chạy, cách kiểm tra, cách rollback.
4. Không đoán: thiếu thông tin (cổng, host, credential, phiên bản) thì hỏi hoặc đọc file cấu hình.
5. Không bao giờ in/ghi bí mật thật vào code, log hoặc câu trả lời.
6. Test đạt thì push lên GitHub rồi deploy, không cần hỏi lại (chủ dự án quyết định 30/12/2026). Không đổi DNS, đổi secret, gửi email hay chạy tác vụ trả phí (RunPod, Gemini) khi chưa được đồng ý.
7. Trả lời người dùng bằng tiếng Việt.
8. Trước khi test, push, deploy hoặc rollback: đọc skill `eznoting-ops` (`.claude/skills/eznoting-ops/SKILL.md`).
9. **Superpowers chỉ dùng cho tính năng lớn.** Quy tắc này thay cho yêu cầu "luôn gọi skill" của `using-superpowers`:
   - Tính năng lớn (chức năng mới nhiều màn hình hoặc nhiều repo, đổi kiến trúc hay cấu trúc dữ liệu), hoặc khi người dùng yêu cầu: dùng đủ brainstorming, writing-plans, test-driven-development.
   - Còn lại (câu hỏi, sửa lỗi, chỉnh giao diện, đổi chữ, cấu hình, tài liệu, deploy): **không gọi** skill Superpowers nào, làm thẳng và chạy test liên quan. Lỗi khó, đã sửa một lần chưa được, thì có thể dùng systematic-debugging.
   - Không chắc lớn hay nhỏ thì coi là nhỏ.

## 8. Những điều đặc thù / bẫy đã biết
- **Model ASR trên máy dev không đầy đủ** (thiếu encoder): `.dockerignore` của Realtime-Server loại `model_vi/en/ft/gipformer` để container tự tải bản đầy đủ vào volume. Nếu ASR báo `IndexError` khi tìm `decoder-*.onnx`, chạy `docker compose down -v` rồi lên lại.
- ASR tải model từ GitHub API có thể bị **rate limit 403**: server bỏ qua cập nhật model fine-tune, không phải lỗi chặn.
- **Phiên bản Node**: deploy cần Node 22.12+ (Dockerfile dùng `node:22`), máy local đang là Node 20.18 → lỗi build vinext/Wrangler khó hiểu. Dùng `nvm use` theo `.nvmrc`.
- **Python lệch phiên bản**: Docker dùng 3.11, máy local là 3.15 → sherpa-onnx/torch có thể không có wheel; dùng venv 3.11.
- **Secret lộ ra client (đã xử lý một phần, 21/12/2026)**: biến `NEXT_PUBLIC_RUNPOD_*` đã bị xóa khỏi `.env.local`/`.dev.vars`; build dừng nếu có `NEXT_PUBLIC_*` mang tên giống bí mật hoặc bundle client chứa bí mật (`scripts/check-public-env.mjs`, `npm run check:secrets`). Key RunPod cũ từng nằm trong bundle Vercel và README commit `init` (repo public): phải xoay key trên RunPod và Worker Secret `RUNPOD_API_KEY`.
- **URL fallback cứng**: `app/api/drive/auth/route.ts` và `app/api/email/route.ts` rơi về `http://localhost:3000` khi thiếu env → trên production sinh link unsubscribe/redirect sai mà không báo lỗi. `useLocalTranscription.ts` rơi về `wss://asr.noting.io.vn`, `qwen-summary.ts` rơi về `https://llm.noting.io.vn` → dev local vô tình gọi server production.
- **Cổng dev không thống nhất**: 3000 (dev), 6789 (dev:local), 3001 (vinext). Google OAuth redirect, Firebase Authorized domains và `extension/manifest.json` chỉ cho phép `localhost:3000`, `localhost:6789`, `noting.io.vn` → chạy ở cổng/domain khác thì đăng nhập Google hoặc extension bị chặn.
- **Đổi domain là đổi 4 nơi**: Firebase Authorized domains, Google OAuth redirect (`/api/drive/callback`, lỗi `redirect_uri_mismatch`), `extension` (manifest + `app-origin.js` + `popup.html`, cần phát hành lại Chrome Store), CORS của Storage/ASR. `ez.noting.io.vn` chưa được thêm ở các nơi này.
- **NEXT_PUBLIC_* chốt lúc build**: Docker image phải nhận qua `--build-arg`; đặt ở runtime không có tác dụng.
- **ASR realtime xác thực bằng vé**: web xin vé 60 giây, dùng một lần qua `POST /api/asr/ticket` (HMAC với `ASR_TICKET_SECRET`, đặt giống nhau ở Worker Secret và env server ASR), gắn `?ticket=` vào URL WebSocket. Server (`asr_auth.py`) kiểm tra vé, Origin (`ASR_ALLOWED_ORIGINS`) và giới hạn kết nối (`ASR_MAX_CONNECTIONS`, `ASR_MAX_CONNECTIONS_PER_USER`, mặc định 20/3). `ASR_AUTH_MODE=off|log|enforce`, mặc định `log` (chỉ ghi log). Đổi định dạng vé phải đổi cả `app/lib/asr-ticket.ts` và `asr_auth.py` (có test vector chung).
- **ASR realtime tự tải model khi khởi động** và cài `cloudflared` bản `latest` không ghim phiên bản → build/khởi động phụ thuộc mạng, healthcheck chờ tới 180 giây.
- **File-Processing**: `Dockerfile` khai `ARG HF_TOKEN` rồi `ENV HF_TOKEN` → token bị ghi vào layer image, trái với comment trong file.
- **Workers Free giới hạn CPU/request**: tóm tắt dài (tới 50 phút với Qwen) phải chia phần; reverse proxy trên VPS cần timeout ≥ 300 giây và hỗ trợ streaming.
- **Firestore/Storage rules**: chỉ có `storage.rules` trong repo, không có `firestore.rules`/`firebase.json` → rules Firestore đang chỉ nằm trên console (cần xác nhận).
- **Tóm tắt chạy trong Durable Object** `SummaryRunner` (`worker/index.ts`): `/api/gemini` có header `x-summary-run` chạy tiếp khi người dùng đóng tab, máy chủ tự lưu biên bản và tạo thông báo (`saveSummaryResult`). Trình duyệt chỉ tự lưu khi máy chủ báo `saved: false`.
- **Workers Logs đã bật, chỉ giữ log của app** (`invocation_logs: false`, vì URL có thể chứa mã chia sẻ). Log được lưu lại, nên không bao giờ log nội dung họp, email, URL đầy đủ hay token.
- **Gemini chặn một số vùng edge**: `wrangler.jsonc` ghim `placement` ở `gcp:us-east4`; đừng bỏ.
- Route `/api/upload` (Vercel Blob) còn trong source nhưng không thấy UI gọi; đừng xóa khi chưa xác minh tích hợp ngoài.
- Có 8 test fail sẵn (30/12/2026: `AIChatModal.session` 3, `AdminAccounts` 5), không phải do thay đổi mới.
