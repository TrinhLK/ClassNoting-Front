---
name: eznoting-ops
description: Quy trình test, deploy và rollback của EzNoting / ClassNoting cho web (Cloudflare Workers), máy chủ phiên âm trực tiếp (VPS, realtime-stt) và xử lý file ghi âm (RunPod), kèm các quy tắc của chủ dự án. Dùng trước khi chạy test, commit, push, deploy, quay lại bản cũ, hoặc thử noting.io.vn sau khi sửa code ở bất kỳ repo nào trong 3 repo ClassNoting.
---

# EzNoting: test, deploy, rollback

`CLAUDE.md` mô tả kiến trúc, biến môi trường và các bẫy. Skill này chỉ ghi quy trình.

| Phần | Repo (nằm cạnh nhau) | Chạy ở đâu | Push `main` có tự deploy không |
|---|---|---|---|
| Web + API | `ClassNoting-Front` | Cloudflare Workers `ez-noting` và `ez-noting-share` | Không |
| Phiên âm trực tiếp | `ClassNoting-Realtime-Server` | VPS, systemd `realtime-stt`, `wss://asr-live.noting.io.vn` | Không |
| File tải lên | `ClassNoting-File-Processing` | RunPod endpoint `ClassNoting-diarize-v2`, chạy Docker image | Không (README repo đó nói tự rebuild là sai với endpoint này) |

## Quy tắc của chủ dự án

1. Sửa code xong và test đạt thì **push lên GitHub, rồi deploy**, không cần hỏi lại. Nếu bước nào bị hệ thống quyền chặn thì hỏi, không tìm đường vòng.
2. Vẫn phải hỏi trước khi: đổi DNS, đổi secret, gửi email, xóa dữ liệu, chạy tác vụ trả phí ngoài phần việc được giao.
3. **Không bao giờ đưa API key, mật khẩu, IP máy chủ hay đường dẫn file khóa lên GitHub.** `ClassNoting-Front` là repo public. Xem `git diff --cached` trước mỗi commit.
4. **Không để dữ liệu người dùng dùng để train mô hình OpenAI**: giữ `store: false` trong mọi request OpenAI, không bật data sharing.
5. **Test phải im lặng**: Chrome luôn có `--mute-audio`, không phát âm thanh ra loa, không tự mở mic.
6. Không đụng vào thay đổi chưa commit không phải của mình. Checkout chính thường có file dở của phiên khác: chỉ `git add` đúng file mình sửa, không `git add -A`, không `git stash`, không `reset`.
7. Báo kết quả bằng tiếng Việt, ghi rõ commit, phiên bản đã deploy và lệnh rollback.

## 1. Web (`ClassNoting-Front`)

Cần Node 22.12+. Nếu `node -v` vẫn ra 20, đưa bản Node 22 của nvm lên đầu `PATH`; `nvm use` có thể không có tác dụng trong shell của Claude.

**Test**

```bash
npx vitest run <file test liên quan>   # trong lúc sửa
npm run lint
npm run typecheck:cloudflare
npm test                               # trước khi push
```

Đo ngày 30/12/2026 trên `d9a2679`: 8 test fail sẵn, gồm 3 ở `AIChatModal.session.test.tsx` và 5 ở `AdminAccounts.test.tsx`. Chỉ được fail đúng các test này; fail thêm là do thay đổi mới.

**Deploy** từ thư mục sạch đúng bằng `origin/main`, có `.env.local` và `.dev.vars` (biến `NEXT_PUBLIC_*` được chốt lúc build):

```bash
git status --short && git log -1 --oneline        # phải sạch, đúng commit cần deploy
npx wrangler deployments list --name ez-noting    # ghi lại version đang chạy để rollback
npx wrangler deployments list --name ez-noting-share
npm ci                                            # khi package-lock.json đổi
npm run build:cloudflare                          # tự dừng nếu bundle lộ secret
npm run deploy:cloudflare                         # deploy cả ez-noting và ez-noting-share
```

`dist/server` có bản sao `.dev.vars`: không commit, không gửi cho ai.

**Kiểm tra**

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://noting.io.vn/                             # 200
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://noting.io.vn/api/transcription    # 401
npx wrangler tail ez-noting                                                               # xem lỗi khi thử
```

Sau đó mở trang vừa sửa bằng Playwright CLI (mục 4).

**Rollback** từng Worker, dùng version đã ghi ở trên:

```bash
npx wrangler rollback <version-id> --name ez-noting
npx wrangler rollback <version-id-share> --name ez-noting-share
```

Cloudflare không cho `ez-noting` rollback về bản trước khi có Durable Object `SummaryRunner` (31/12/2026). Muốn về trước đó: revert code nhưng giữ class `SummaryRunner`, `durable_objects` và `migrations` trong `wrangler.jsonc`, rồi build và deploy lại.

Rồi `git revert` commit lỗi và push, để lần deploy sau không đưa lỗi trở lại. Rollback không hoàn tác dữ liệu Firestore hay secret.

**Extension Chrome**: deploy web không phát hành extension. Chủ dự án tự tải file ZIP lên Chrome Web Store.

## 2. Phiên âm trực tiếp (`ClassNoting-Realtime-Server`)

**Restart sẽ ngắt mọi người đang ghi âm.** Phải kiểm tra không có kết nối nào trước khi restart.

**Test** (chạy bằng `unittest`, `.venv` không có pytest):

```bash
.venv/bin/python -m unittest test_asr_auth test_language_routing test_live_text test_paragraph_boundaries test_speaker_diarization
```

Không chạy `test_mic_client*.py` và `test_ws_remote.py` như test tự động: chúng mở mic thật. Đổi định dạng vé ASR thì phải sửa cả `asr_auth.py` và `app/lib/asr-ticket.ts` của web.

**Deploy.** Địa chỉ và cách SSH nằm trong bộ nhớ dự án (`classnoting-system`), không ghi vào repo. Dưới đây `$VPS` là đích SSH đó. Mỗi bản nằm ở `/opt/realtime-stt/releases/<sha đầy đủ>/{source,venv}`; model và secret nằm ngoài thư mục này.

Trên máy Mac, sau khi đã push `main`:

```bash
SHA=$(git rev-parse origin/main)
ssh $VPS "mkdir -p /opt/realtime-stt/releases/$SHA/source"
git archive $SHA '*.py' hotwords.txt requirements.txt README.md | ssh $VPS "tar -x -C /opt/realtime-stt/releases/$SHA/source"
```

Trên VPS, với `SHA` là bản mới và `OLD` là SHA đang có trong `ExecStart`:

```bash
systemctl show realtime-stt -p ExecStart                     # lấy OLD, ghi lại để rollback
R=/opt/realtime-stt/releases
cp -a $R/$OLD/venv $R/$SHA/venv                              # requirements.txt đổi thì cài thêm vào venv mới
$R/$SHA/venv/bin/python -m py_compile $R/$SHA/source/*.py
ss -Htn state established '( sport = :6006 )' | wc -l        # phải là 0 thì mới restart
sed -i "s/$OLD/$SHA/g" /etc/systemd/system/realtime-stt.service
systemctl daemon-reload && systemctl restart realtime-stt
```

- Giữ nguyên các drop-in `10-asr-auth.conf` và `20-memory.conf`; không in nội dung `/etc/realtime-stt/*.env`.
- **Không xóa release `35f6730…`**: `hotwords.txt` và `model_hy` trong `/var/lib/realtime-stt` là symlink trỏ vào đó. Vì vậy sửa `hotwords.txt` trong repo cũng chưa có tác dụng cho tới khi đổi symlink.

**Kiểm tra**: log có `Systems Ready!` và `server listening`, rồi bắt tay WebSocket từ ngoài phải ra `101`.

```bash
ssh $VPS "systemctl is-active realtime-stt; journalctl -u realtime-stt -n 30 --no-pager -o cat"
curl -si --http1.1 --max-time 10 -H "Connection: Upgrade" -H "Upgrade: websocket" \
  -H "Sec-WebSocket-Version: 13" -H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" \
  "https://asr-live.noting.io.vn/?language=vi" | head -1
```

`502` là máy chủ ASR không trả lời, `530`/`1033` là tunnel chết (service `realtime-stt-tunnel`). `docs/LIVE_ASR_RUNBOOK.md` còn mô tả Zeabur cũ: chỉ dùng phần chẩn đoán mã lỗi.

**Rollback**: kiểm tra kết nối bằng `0` như trên, đổi `$SHA` về `$OLD` trong file service bằng `sed`, `daemon-reload`, `restart`, kiểm tra lại. Sau đó `git revert` và push.

## 3. File tải lên (`ClassNoting-File-Processing`)

Push `main` **không** deploy. Phải build image, đẩy lên Docker Hub, rồi tạo release mới trong RunPod.

Image: `trinhlkvnu/classnoting-file-processing`. Bản đang chạy từ 30/12/2026 là `cpu-v6-gipformer`, bản trước là `cpu-v4`. `cpu-v5-audio` chưa từng được deploy. Luôn dùng tag mới, không ghi đè tag cũ.

**Build và test** từ bản sạch của `origin/main`, vì checkout có thể có file dở và repo không có `.dockerignore`:

```bash
IMG=trinhlkvnu/classnoting-file-processing:cpu-vN-<tên-ngắn>
D=$(mktemp -d) && git archive origin/main | tar -x -C "$D"
docker build --platform linux/amd64 -f "$D/Dockerfile.cpu" -t $IMG "$D"
docker run --rm --platform linux/amd64 $IMG sh -c 'pip install -q pytest && python -m pytest -q test_vi_segments.py'
docker push $IMG      # chỉ khi test đạt
```

- Test viết cho pytest (image không có sẵn); chạy bằng `unittest` sẽ báo OK với 0 test.
- Dùng `Dockerfile.cpu`. `Dockerfile` thường ghi `HF_TOKEN` vào layer image, không được đẩy bản đó lên Docker Hub.
- Giữ model Gipformer ở revision MIT đã ghim trong `ai_engine.py`. Bản mới hơn cấm dùng thương mại.

**Deploy**: RunPod console > Serverless > `ClassNoting-diarize-v2` > Manage > New release > nhập tag mới. Nếu không vào được console thì báo chủ dự án làm bước này và gửi tag cần nhập.

**Kiểm tra**: gửi một đoạn ghi âm công khai ngắn (không dùng ghi âm của người dùng) qua endpoint, chờ `COMPLETED` và đọc transcript. Bước này tốn một ít phí RunPod.

**Rollback**: New release với tag trước đó, rồi `git revert` và push.

## 4. Thử noting.io.vn bằng Playwright CLI

```bash
playwright-cli -s=eznoting open https://noting.io.vn
playwright-cli -s=eznoting snapshot            # trang tải chậm: snapshot rỗng thì chờ vài giây rồi gọi lại
playwright-cli -s=eznoting console error
playwright-cli -s=eznoting close
```

- Chạy ẩn và tắt tiếng nhờ `~/.playwright/cli.config.json` (`headless: true`, `--mute-audio`). Trên máy khác, tạo lại cấu hình này trước.
- Chưa đăng nhập chỉ thấy `/login`, `/extension`, `/privacy` và link chia sẻ. Trang bên trong cần chủ dự án tự đăng nhập Google; không nhập mật khẩu thay.
- Đây là production với dữ liệu thật: chỉ xem. Không tạo, sửa, xóa cuộc họp hay bấm tóm tắt, trừ khi việc được giao yêu cầu.
- Chạy từ thư mục tạm, để ảnh và snapshot `.playwright-cli/` không lẫn vào repo.

## 5. Thứ tự khi đổi nhiều phần

Deploy phía nhận trước, phía gửi sau: máy chủ phiên âm hoặc RunPod trước, web sau. Rollback theo chiều ngược lại. Mỗi phần kiểm tra xong mới sang phần tiếp theo.
