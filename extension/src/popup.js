/* eslint-disable */
import { DEFAULT_APP_ORIGIN, getAllowedAppOrigin } from "./app-origin.js";

(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);

  let currentTabId = null;
  let serverList = [];
  let timerHandle = null;
  let actionMessageUntil = 0;

  function refresh() {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      currentTabId = tabs && tabs[0] ? tabs[0].id : null;
      chrome.runtime.sendMessage({ type: "CN_GET_STATE" }, (st) => {
        if (!st) return;
        render(st);
      });
    });
  }

  function fmtElapsed(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const hh = String(Math.floor(s / 3600)).padStart(2, "0");
    const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
    const ss = String(s % 60).padStart(2, "0");
    return `${hh}:${mm}:${ss}`;
  }

  // Thẻ live của tab hiện tại: tên + timer + số liệu từ server.
  function fillLiveCard(mine) {
    const box = $("activeSummary");
    if (timerHandle) {
      clearInterval(timerHandle);
      timerHandle = null;
    }
    if (!mine) {
      box.style.display = "none";
      $("speakerDiag").style.display = "none";
      return;
    }
    box.style.display = "block";
    const srv = serverList.find((s) => s.sessionId === mine.sessionId);
    $("liveTitle").textContent = srv?.title || "Cuộc họp Google Meet";
    const diag = $("speakerDiag");
    if (diag) {
      const rosterCount = Number.isFinite(mine.rosterCount)
        ? mine.rosterCount
        : Number(srv?.participantCount || 0);
      const statuses = Object.entries(mine.speakerStatus || {}).map(([source, value]) => {
        const pauses = value.segmentation?.boundary_events && value.segmentation.pause_seconds === 1
          ? "ngắt đoạn sau 5 nhịp, mỗi nhịp 1 giây" : "server chưa xác nhận nhịp ngắt 1 giây";
        const model = value.language === "en" ? "English Zipformer" : value.model?.family || "server chưa báo model";
        return `${source}: ${model}; ${value.autoLanguage ? `tự nhận diện Việt/Anh${value.language ? (value.language === "en" ? " · đang dùng tiếng Anh" : " · đang dùng tiếng Việt") : ""}` : "chưa có tự nhận diện ngôn ngữ"}; ${pauses}; ${value.diarization ? "diarization bật" : "diarization tắt"} (protocol ${value.protocol || "?"})`;
      });
      const active = mine.activeSpeaker ? `; active speaker: ${mine.activeSpeaker}` : "; chưa bắt được active speaker";
      diag.textContent = `Định danh: ${statuses.join(" · ") || "chưa nhận trạng thái từ ASR"}. Meet roster: ${rosterCount} người${active}.`;
      diag.style.color = statuses.some(s => s.includes("diarization tắt")) || rosterCount === 0 ? "#b45309" : "#475569";
      diag.style.display = "block";
    }
    if (document.activeElement !== $("renameInput")) {
      $("renameInput").value = (srv && srv.title) || "";
    }
    const counts = srv
      ? `${srv.segmentCount || 0} câu nhận dạng · ${srv.participantCount || 0} người`
      : "Đang khởi tạo phiên...";
    $("liveCounts").textContent = counts;
    const tick = () => {
      const cur = serverList.find((s) => s.sessionId === mine.sessionId);
      const started = cur && cur.startedAt;
      $("liveTimer").textContent = started ? `● ${fmtElapsed(Date.now() - started)}` : "●";
    };
    tick();
    timerHandle = setInterval(tick, 1000);
  }

  function render(st) {
    if ($("codeVersion")) $("codeVersion").textContent = st.codeVersion || "?";
    $("consentBox").style.display = st.consent ? "none" : "block";
    $("autoStart").checked = st.autoStart !== false && st.consent === true;
    if (document.activeElement !== $("appOrigin")) $("appOrigin").value = st.appOrigin || DEFAULT_APP_ORIGIN;
    const authEl = $("authState");
    if (st.authed) {
      authEl.textContent = st.email || "Đã đăng nhập";
      authEl.className = "ok";
      $("loginHint").style.display = "none";
      $("loginBtn").style.display = "none";
    } else {
      authEl.textContent = "Chưa đăng nhập";
      authEl.className = "muted";
      $("loginHint").style.display = "block";
      $("loginBtn").style.display = "block";
    }
    const live = st.liveTabs || [];
    const mine = currentTabId != null ? live.find((t) => t.tabId === currentTabId || t.recorderTabId === currentTabId) : null;
    const liveEl = $("liveState");
    const audioState = mine?.audioState;
    const preparingAudio = audioState?.state === "starting" && Date.now() - audioState.at < 45000;
    const recording = audioState?.state === "web_recording";
    const canStartAudio = mine?.recorderTabId !== currentTabId && !preparingAudio && !recording && !mine?.captureRequested;
    if (mine) {
      liveEl.textContent = recording ? "Đang ghi âm cuộc họp"
        : mine.captureRequested ? "Phiên ghi âm đang chờ lưu" : "Phiên Google Meet";
      $("statusDot").classList.add("live");
    } else if (live.length > 0) {
      liveEl.textContent = "Đang ghi ở tab khác";
      $("statusDot").classList.add("live");
    } else {
      liveEl.textContent = "Sẵn sàng ghi";
      $("statusDot").classList.remove("live");
    }
    fillLiveCard(mine);
    $("idleSummary").style.display = mine ? "none" : "block";
    $("liveCard").style.display = "none";
    $("startBtn").style.display = canStartAudio ? "block" : "none";
    $("endBtn").style.display = mine ? "block" : "none";
    $("startBtn").style.flex = "1";
    $("endBtn").style.flex = "1";
    if ($("endBtn").disabled || $("startBtn").disabled || Date.now() < actionMessageUntil) return;
    if (mine && mine.unhealthy) {
      showActionMsg("Không đọc được dữ liệu phòng họp — thử mở panel People/Chat trong Meet.", true);
    }
    // Trạng thái thu audio realtime (offscreen): tốt thì hiện số câu ASR,
    // lỗi thì hiện đúng nguyên nhân (tab chưa phát tiếng / WS chết...).
    if (mine) {
      const a = mine.audioState;
      if (!a) {
        showActionMsg("Bấm Bắt đầu tab này để ghi âm.", false);
      } else {
        const AUDIO_MSGS = {
          starting: preparingAudio ? "Đang mở trang ghi âm…" : "Chưa nhận được âm thanh. Bấm Bắt đầu tab này để thử lại.",
          capturing: "Audio: đã thu được tiếng tab.",
          web_recording: "Đang ghi âm tab Meet và nhận dạng lời nói trên EzNoting.",
          ws_connecting: "Audio: đang nối server ASR...",
          ws_open: "Audio: đã nối ASR, chờ câu nói đầu tiên...",
          transcribing: null, // hiện số câu bên dưới
          stopped: "Audio: đã dừng thu.",
          mic_failed: `Mic cục bộ chưa thu được (${a.detail || "cấp quyền micro nếu cần"}); audio tab vẫn được ghi.`,
          mic_status: "Trạng thái micro được khóa theo nút mic của Meet.",
          offscreen_failed: `Audio LỖI: không mở được offscreen (${a.detail || ""}). Reload extension rồi thử lại.`,
          capture_failed: `Audio LỖI: không lấy được audio tab (${a.detail || ""}). ${
            /active stream/i.test(a.detail || "")
              ? "Tab đang bị 1 phiên thu khác giữ (tắt extension ghi màn hình khác, bấm Kết thúc rồi Bắt đầu lại)."
              : "Quay lại tab Meet và bấm Bắt đầu lại."
          }`,
          ws_retrying: `Audio: ${a.detail || "đang thử nối lại ASR..."}`,
          ws_dead: "Audio LỖI: không nối được server ASR. Kiểm tra server asr-live.",
          diarization_disabled: `Audio vẫn nhận dạng chữ, nhưng server chưa nạp model diarization (${a.detail || ""}).`,
          protocol_error: `Audio đã kết nối nhưng server chưa hỗ trợ giao thức speaker (${a.detail || ""}).`,
          language_unavailable: "Server chưa hỗ trợ tự nhận diện tiếng Việt/Anh. Audio vẫn được lưu; cần cập nhật dịch vụ STT.",
          speaker_status: "Audio: đã nhận được trạng thái diarization từ server.",
        };
        if (a.state === "mic_status") {
          showActionMsg(a.micCapture === "enabled" ? "Mic cục bộ đang thu vì mic Meet được bật." : "Mic cục bộ đã khóa; chỉ audio tab tiếp tục được ghi.", false);
        } else if (a.state === "transcribing") {
          const when = a.lastFinalAt
            ? new Date(a.lastFinalAt).toLocaleTimeString("vi-VN")
            : "?";
          showActionMsg(`Audio: ASR đã trả ${a.finals || 0} câu (mới nhất lúc ${when}).`, false);
        } else {
          const msg = AUDIO_MSGS[a.state] || `Audio: trạng thái ${a.state}.`;
          showActionMsg(msg, /LỖI/.test(msg));
        }
      }
    }
    // Trạng thái lần đẩy cuối: hết cảnh "số 0 bí ẩn" — lỗi nào hiện mặt chữ đó.
    if (mine && mine.lastFlush && mine.lastFlush.status !== "ok") {
      const at = mine.lastFlush.at ? new Date(mine.lastFlush.at).toLocaleTimeString("vi-VN") : "?";
      const FLUSH_MSGS = {
        unauthorized: `Đẩy dữ liệu thất bại lúc ${at}: token hết hạn — mở web app, F5 lại tab web để đẩy token mới.`,
        network: `Đẩy dữ liệu thất bại lúc ${at}: không kết nối được EzNoting.`,
      };
      const raw = mine.lastFlush.status || "";
      const msg = FLUSH_MSGS[raw] || `Đẩy dữ liệu thất bại lúc ${at} (mã ${raw}).`;
      showActionMsg(msg, true);
    }
  }

  $("consentBtn").addEventListener("click", () => {
    $("autoStart").checked = true;
    chrome.runtime.sendMessage(
      { type: "CN_SET_SETTINGS", consent: true, autoStart: true },
      () => refresh()
    );
  });

  $("saveBtn").addEventListener("click", () => {
    const autoStart = $("autoStart").checked;
    const rawOrigin = $("appOrigin").value.trim();
    const appOrigin = rawOrigin ? getAllowedAppOrigin(rawOrigin) : DEFAULT_APP_ORIGIN;
    if (!appOrigin) {
      showActionMsg(`Địa chỉ máy chủ không được hỗ trợ. Dùng ${DEFAULT_APP_ORIGIN}.`, true);
      return;
    }
    chrome.runtime.sendMessage(
      {
        type: "CN_SET_SETTINGS",
        consent: autoStart,
        autoStart,
        appOrigin,
      },
      (res) => {
        if (!res?.ok) showActionMsg("Không lưu được cài đặt.", true);
        refresh();
      }
    );
  });

  const REASONS = {
    no_consent: "Cần bật quyền tự động ghi trong Cài đặt nâng cao.",
    no_auth: "Chưa đăng nhập — mở web app EzNoting, đăng nhập, rồi F5 lại tab web.",
    token_expired: "Token hết hạn — mở web app, F5 lại tab web để đẩy token mới, rồi thử lại.",
    bad_link: "Tab này không phải link Google Meet được hỗ trợ.",
    rate_limited: "Bấm quá nhanh — đợi 1 phút rồi thử lại.",
    server_error: "Máy chủ EzNoting gặp lỗi. Hãy thử lại sau.",
    network: "Không gọi được web app — kiểm tra mạng, rồi Reload extension ở chrome://extensions để nhận quyền host mới.",
    api_failed: "Không tạo được phiên — kiểm tra mạng và địa chỉ web app.",
    auto_off: "Chế độ tự động đang tắt.",
    ending: "Phiên này đang kết xuất. Hãy chờ lưu xong.",
    capture_failed: "Chưa mở được trang ghi âm. Hãy thử lại trên tab Meet.",
    error: "Lỗi không xác định — thử lại.",
  };

  function showActionMsg(text, isError) {
    const el = $("actionMsg");
    el.textContent = text;
    el.style.display = "block";
    el.style.color = isError ? "#dc2626" : "#059669";
  }

  // Khóa nút lúc request đang chạy — chống nháy đúp tạo trùng phiên.
  function setBusy(btn, busy, label) {
    btn.disabled = busy;
    btn.style.opacity = busy ? "0.6" : "";
    if (busy) btn.dataset.label = btn.textContent;
    btn.textContent = busy ? label : btn.dataset.label || btn.textContent;
  }

  function formatCounts(c) {
    if (!c) return "";
    return ` (${c.segments || 0} câu · ${c.chat || 0} chat · ${c.participants || 0} người)`;
  }

  $("startBtn").addEventListener("click", () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs[0];
      if (!tab) return;
      setBusy($("startBtn"), true, "Đang tạo...");
      chrome.runtime.sendMessage({ type: "CN_MANUAL_START", tabId: tab.id }, (res) => {
        setBusy($("startBtn"), false);
        if (res && !res.ok) {
          const extra = res.status ? ` (HTTP ${res.status})` : "";
          showActionMsg((REASONS[res.reason] || REASONS.error) + extra, true);
        } else if (res && res.ok) {
          showActionMsg(
            res.waitingForWeb ? "Đang mở EzNoting. Nếu được hỏi, hãy đăng nhập; ghi âm sẽ tự bắt đầu." : "Đang mở trang ghi âm…",
            false
          );
        }
        refresh();
      });
    });
  });

  $("loginBtn").addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "CN_GET_STATE" }, (st) => {
      chrome.tabs.create({ url: getAllowedAppOrigin(st?.appOrigin) || DEFAULT_APP_ORIGIN });
    });
  });

  const END_REASONS = {
    no_session: "Tab này không có phiên đang ghi (có thể đã kết thúc trước đó).",
    audio_pending: "Chưa xác nhận được bản ghi đã lưu. Giữ trang ghi âm mở và thử kết xuất lại.",
    pending_events: "Chưa đồng bộ xong bình luận hoặc danh sách tham gia. Hãy thử kết xuất lại.",
    token_expired: REASONS.token_expired,
    network: REASONS.network,
    error: "Lỗi không xác định — thử lại.",
  };

  $("endBtn").addEventListener("click", () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs[0];
      if (!tab) return;
      setBusy($("endBtn"), true, "Đang kết xuất...");
      showActionMsg("Đang kết thúc và kết xuất...", false);
      chrome.runtime.sendMessage({ type: "CN_MANUAL_END", tabId: tab.id }, (res) => {
        setBusy($("endBtn"), false);
        actionMessageUntil = Date.now() + 12000;
        if (res && res.ok) {
          if (res.empty) {
            showActionMsg(
              "Đã kết thúc nhưng phiên không thu được dữ liệu nào nên không tạo biên bản." +
                " Hãy F5 lại tab Meet rồi ghi lại.",
              true
            );
          } else {
            showActionMsg(
              (res.meetingId
                ? `Đã kết thúc. Biên bản: /meeting/${res.meetingId} (mở từ dashboard).`
                : "Đã kết thúc phiên ghi.") + formatCounts(res.counts)
                + (res.eventsPending ? " Một số chat hoặc điểm danh cuối chưa đồng bộ được." : ""),
              false
            );
          }
        } else {
          showActionMsg((res && END_REASONS[res.reason]) || END_REASONS.error, true);
        }
        refresh();
      });
    });
  });

  // Liệt kê mọi phiên live trên server (kể cả phiên mồ côi) + kết thúc từng cái.
  function renderServerSessions(list) {
    const box = $("serverSessions");
    box.innerHTML = "";
    if (!list || list.length === 0) {
      box.style.display = "none";
      return;
    }
    box.style.display = "block";
    const title = document.createElement("div");
    title.className = "muted";
    title.textContent = `Phiên live trên server (${list.length}) — kể cả phiên mồ côi:`;
    box.appendChild(title);
    list.forEach((s) => {
      const row = document.createElement("div");
      row.className = "row";
      const name = document.createElement("span");
      name.className = "muted";
      name.style.overflow = "hidden";
      name.style.textOverflow = "ellipsis";
      name.style.whiteSpace = "nowrap";
      name.style.maxWidth = "180px";
      name.textContent = `${s.title || s.sessionId} (${s.segmentCount || 0} câu)`;
      name.title = s.sessionId;
      const btn = document.createElement("button");
      btn.className = "ghost";
      btn.textContent = "Kết thúc";
      btn.addEventListener("click", () => {
        btn.disabled = true;
        chrome.runtime.sendMessage({ type: "CN_END_SESSION", sessionId: s.sessionId }, (res) => {
          if (res && res.ok) {
            showActionMsg(
              res.empty
                ? `Đã đóng phiên rỗng (${s.sessionId.slice(0, 8)}...).`
                : `Đã kết thúc${res.meetingId ? `, biên bản /meeting/${res.meetingId}` : ""}${formatCounts(res.counts)}.`,
              false
            );
          } else {
            showActionMsg((res && END_REASONS[res.reason]) || END_REASONS.error, true);
          }
          refreshServerSessions();
          refresh();
        });
      });
      row.appendChild(name);
      const btns = document.createElement("span");
      btns.style.display = "flex";
      btns.style.gap = "4px";
      btns.appendChild(btn);
      row.appendChild(btns);
      box.appendChild(row);
    });
  }

  function refreshServerSessions() {
    chrome.runtime.sendMessage({ type: "CN_LIST_SESSIONS" }, (res) => {
      if (res && res.ok) {
        serverList = res.sessions || [];
        renderServerSessions(serverList);
        // Cập nhật tên/counts/timer của thẻ live nếu đang mở.
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          const tid = tabs && tabs[0] ? tabs[0].id : null;
          chrome.runtime.sendMessage({ type: "CN_GET_STATE" }, (st) => {
            if (!st) return;
            const live = st.liveTabs || [];
            fillLiveCard(tid != null ? live.find((t) => t.tabId === tid || t.recorderTabId === tid) || null : null);
          });
        });
      }
    });
  }

  $("renameBtn").addEventListener("click", () => {
    const title = $("renameInput").value.trim();
    if (!title) {
      showActionMsg("Nhập tên mới trước khi đổi.", true);
      return;
    }
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs[0];
      if (!tab) return;
      chrome.runtime.sendMessage(
        { type: "CN_RENAME_SESSION", tabId: tab.id, title },
        (res) => {
          if (res && res.ok) {
            showActionMsg(`Đã đổi tên thành "${res.title}".`, false);
            refreshServerSessions();
          } else {
            showActionMsg("Đổi tên thất bại — thử lại.", true);
          }
        }
      );
    });
  });

  // Chẩn đoán DOM tab Meet hiện tại — copy kết quả gửi dev để viết selector khớp.
  $("diagBtn").addEventListener("click", () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs[0];
      if (!tab) return;
      const area = $("diagOut");
      area.style.display = "block";
      area.value = "Đang thu thập DOM...";
      chrome.runtime.sendMessage({ type: "CN_DIAG_REQUEST", tabId: tab.id }, (res) => {
        if (res && res.ok && res.diag) {
          const d = res.diag;
          const lines = [
            `url: ${d.url}`,
            `title: ${d.title}`,
            `content: bản ${d.codeVersion || "?"} | sessionId: ${d.sessionId || "(chưa có)"} | queuePending: ${d.queuePending || 0}`,
            `roster: ${(d.rosterNames || []).join(" | ") || "(rỗng)"}`,
            `observed: chat=${d.chatObserved ? "sống" : "CHẾT"} | caption=${d.captionObserved ? "sống" : "CHẾT"}`,
            "--- checks ---",
          ];
          (d.checks || []).forEach((c) => {
            let detail = "";
            if (c.count !== undefined) detail = `count=${c.count}`;
            else if (c.matched !== undefined) detail = `matched=${c.matched}`;
            else if (c.length !== undefined) detail = `length=${c.length}`;
            else if (c.indicatorCount !== undefined) detail = `name=${c.name || "(rỗng)"}; indicators=${c.indicatorCount}`;
            else if (c.name !== undefined) detail = `name=${c.name || "(rỗng)"}`;
            else if (c.found !== undefined) detail = `found=${c.found}`;
            else if (c.error) detail = `ERROR=${c.error}`;
            lines.push(`[${c.label}] ${detail}`);
            if (c.sample) lines.push(`  sample: ${c.sample}`);
            if (c.chain) lines.push(`  chain: ${c.chain}`);
          });
          area.value = lines.join("\n");
        } else {
          area.value =
            "Không lấy được DOM (content script chưa gắn vào tab — hãy F5 lại tab Meet). " +
            `reason=${(res && res.reason) || "?"}`;
        }
      });
    });
  });

  refresh();
  refreshServerSessions();
  // Audio starts asynchronously after session creation. Keep diagnostics live
  // while this popup is open instead of freezing the initial "starting" state.
  setInterval(refresh, 1000);
  setInterval(refreshServerSessions, 5000);
})();
