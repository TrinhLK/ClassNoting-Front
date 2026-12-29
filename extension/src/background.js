/* eslint-disable */
/**
 * background.js — Service worker (MV3 module): phát hiện tab họp, quản lý
 * session, gom batch events, mở ghi âm web, tự end khi rời phòng.
 */
import { DEFAULT_APP_ORIGIN, getAllowedAppOrigin } from "./app-origin.js";

const CODE_VERSION = chrome.runtime.getManifest().version;
const FLUSH_MS = 2000;
const HEARTBEAT_TIMEOUT_MS = 2 * 60 * 1000;

// tabId -> { sessionId, provider, url, lastSeen, queue: [], spans: [], captions: [] }
const tabs = new Map();
const notifiedNoAuth = new Set();

async function getSettings() {
  const s = await chrome.storage.sync.get(["appOrigin", "autoStart", "consent"]);
  return {
    appOrigin: getAllowedAppOrigin(s.appOrigin) || DEFAULT_APP_ORIGIN,
    autoStart: s.autoStart !== false,
    consent: s.consent === true,
  };
}

async function getAuth() {
  const s = await chrome.storage.session.get(["idToken", "uid", "email", "displayName"]);
  return s.idToken ? s : null;
}

async function apiFetch(path, body, method) {
  const { appOrigin } = await getSettings();
  const auth = await getAuth();
  if (!auth) {
    const err = new Error("NO_AUTH");
    err.code = "NO_AUTH";
    throw err;
  }
  const m = method || "POST";
  const res = await fetch(`${appOrigin}${path}`, {
    method: m,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${auth.idToken}`,
    },
    ...(m === "GET" ? {} : { body: JSON.stringify(body) }),
  });
  if (res.status === 401) {
    // Drop only the rejected token: the live tabs stay, and a newer token may already be here.
    const latest = await getAuth();
    if (latest && latest.idToken !== auth.idToken) return apiFetch(path, body, method);
    await chrome.storage.session.remove(["idToken", "uid", "email", "displayName"]);
    const err = new Error("UNAUTHORIZED");
    err.code = "UNAUTHORIZED";
    throw err;
  }
  return res;
}

// Treat concurrent Stop requests from Meet and the recorder as one operation.
const endingSessions = new Map();

function endSessionById(sessionId) {
  if (!endingSessions.has(sessionId)) {
    endingSessions.set(sessionId, finishSession(sessionId).finally(() => endingSessions.delete(sessionId)));
  }
  return endingSessions.get(sessionId);
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function drainQueue(tabId, tab) {
  if (tab.flushing) await tab.flushing;
  while (tab.queue.length) {
    const before = tab.queue.length;
    await flushTab(tabId);
    if (tab.queue.length >= before) return false;
  }
  return true;
}

async function finishSession(sessionId) {
  await tabsReady;
  const entries = [...tabs].filter(([, tab]) => tab.sessionId === sessionId);
  let eventsPending = false;
  try {
    for (const [tabId, tab] of entries) {
      if (!tab.extraTab) {
        // A frozen Meet tab never answers; do not let it hold the recording open.
        const stopped = await Promise.race([
          chrome.tabs.sendMessage(tabId, { type: "CN_STOP" }).catch(() => null),
          delay(5000),
        ]);
        if (stopped?.ok === false) eventsPending = true;
      }
      if (!await drainQueue(tabId, tab)) {
        await delay(1500);
        if (!await drainQueue(tabId, tab)) eventsPending = true;
      }
    }
    // Unsent chat must not keep the web recorder running: with audio, stop and save anyway.
    if (eventsPending && !entries.some(([, tab]) => tab.captureRequested)) return { error: "pending_events" };

    let result;
    for (const [, tab] of entries) {
      const saved = await stopAudioCapture(tab);
      if (saved?.archiveFailed) return { error: "audio_pending" };
      if (saved?.meetingId) result = { meetingId: saved.meetingId };
    }
    if (!result) {
      const res = await apiFetch("/api/extension/end", { sessionId });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) return { error: "api_failed", status: res.status };
      result = data;
    }
    if (eventsPending) result.eventsPending = true;

    for (const [tabId, tab] of entries) {
      if (tab.recorderPort) replyToRecorder(tab.recorderPort, { type: "finished", ...result });
      if (tabs.get(tabId) !== tab) continue;
      tabs.delete(tabId);
      setBadge(tabId, "", undefined);
    }
    await persistTabs();
    return result;
  } catch (e) {
    if (e.code === "NO_AUTH" || e.code === "UNAUTHORIZED") return { error: "token_expired" };
    return { error: "network" };
  }
}

function notifyLoginRequired() {
  chrome.notifications.create("cn-login", {
    type: "basic",
    iconUrl: "icons/icon128.png",
    title: "EzNoting cần đăng nhập",
    message: "Mở web app EzNoting và đăng nhập để extension tự ghi chú cuộc họp.",
  }).catch(() => {});
}

function setBadge(tabId, text, color) {
  chrome.action.setBadgeText({ text, tabId }).catch(() => {});
  if (color) chrome.action.setBadgeBackgroundColor({ color, tabId }).catch(() => {});
}

// ---- Token relay từ web app (ExtensionBridge) ----
chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "CLASSNOTING_PING") {
    sendResponse({ ok: true, version: chrome.runtime.getManifest().version });
    return false;
  }
  if (msg?.type === "CLASSNOTING_AUTH" && msg.idToken && msg.uid) {
    chrome.storage.session
      .set({ idToken: msg.idToken, uid: msg.uid, email: msg.email, displayName: msg.displayName })
      .then(() => {
        sendResponse({ ok: true });
        return resumePendingStart();
      })
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
});

// ---- Flush batch events ----
async function flushTab(tabId) {
  const t = tabs.get(tabId);
  if (!t) return;
  if (t.flushing) return t.flushing;
  t.flushing = (async () => {
    if (!t.sessionId || !t.queue.length) return;
    let bytes = 0, count = 0;
    for (const item of t.queue.slice(0,100)) {
      const size = new TextEncoder().encode(JSON.stringify(item)).length;
      if (count && bytes + size > 400000) break;
      bytes += size; count++;
    }
    const batch = t.queue.splice(0, count);
    const byKind = {};
    for (const ev of batch) (byKind[ev.kind] ||= []).push(ev.payload);
    const events = Object.entries(byKind).map(([kind, items]) => kind === "participants"
      ? { kind, participants: items[items.length - 1] } : kind === "chat"
      ? { kind, messages: items } : kind === "attendance" ? {kind, observations:items} : { kind, segments: items });
    try {
      const res = await apiFetch("/api/extension/events", { sessionId: t.sessionId, events });
      if (res.status === 404 || res.status === 409) {
        // The server closed this session: retrying can never succeed.
        t.sessionEnded = true;
      } else if (!res.ok) throw new Error(`HTTP ${res.status}`);
      t.lastFlush = { at: Date.now(), status: "ok", count: batch.length };
    } catch (e) {
      t.queue.unshift(...batch);
      t.lastFlush = { at: Date.now(), status: String(e.message), count: batch.length };
      if ((e.code === "NO_AUTH" || e.code === "UNAUTHORIZED") && !notifiedNoAuth.has(t.sessionId)) {
        notifiedNoAuth.add(t.sessionId); notifyLoginRequired();
      }
    }
    await persistTabs();
  })();
  try { await t.flushing; } finally { t.flushing = null; }
}

setInterval(() => {
  tabs.forEach((_, tabId) => flushTab(tabId));
}, FLUSH_MS);

// Gửi sessionId (+ tên hiển thị chủ phiên để map "You"/"Bạn" trong caption)
// xuống tab Meet. Fire-and-forget có bắt lỗi để khỏi tràn trang Errors.
async function pushSession(tabId, sessionId) {
  try {
    const auth = await getAuth();
    await chrome.tabs.sendMessage(tabId, {
      type: "CN_SESSION",
      sessionId,
      ownerDisplayName: auth?.displayName || auth?.email || "",
    });
  } catch (e) { /* tab đóng hoặc chưa gắn content script */ }
}

// ---- Đảm bảo session khi phát hiện phòng họp ----
// opts.manual=true (nút "Bắt đầu tab này" trong popup): cú bấm xác nhận ghi
// riêng tab hiện tại, không yêu cầu bật quyền tự động ghi.
// tryEnsureSession trả { sessionId } hoặc { error, status } để popup chẩn đoán
// chính xác (thay vì một message chung chung).
const pendingSessions = new Map();

async function tryEnsureSession(tabId, info, opts) {
  await tabsReady;
  const pending = pendingSessions.get(tabId);
  if (pending) {
    const result = await pending;
    if (result.sessionId || !opts?.manual) return result;
  }
  if (pendingSessions.has(tabId)) return tryEnsureSession(tabId, info, opts);
  const task = ensureSessionForTab(tabId, info, opts).finally(() => pendingSessions.delete(tabId));
  pendingSessions.set(tabId, task);
  return task;
}

async function ensureSessionForTab(tabId, info, opts) {
  const { autoStart, consent } = await getSettings();
  if (!opts?.manual && !consent) return { error: "no_consent" };
  if (!opts?.manual && !autoStart) return { error: "auto_off" };
  let existing = tabs.get(tabId);
  if (existing?.sessionEnded && !existing.captureRequested && !endingSessions.has(existing.sessionId)) {
    tabs.delete(tabId);
    existing = null;
  }
  if (existing?.sessionId) {
    if (endingSessions.has(existing.sessionId)) return { error: "ending" };
    existing.lastSeen = Date.now();
    // BẮT BUỘC gửi CN_SESSION (không chỉ trả sendResponse — content không đọc
    // response của CN_MEETING_STATE). Thiếu dòng này, tab F5 lại là mồ côi
    // session vĩnh viễn dù session live vẫn tồn tại (đã thấy thực tế).
    pushSession(tabId, existing.sessionId);
    return { sessionId: existing.sessionId };
  }
  const auth = await getAuth();
  if (!auth) {
    if (!opts?.manual) notifyLoginRequired();
    return { error: "no_auth" };
  }
  try {
    const res = await apiFetch("/api/extension/session", {
      meetingUrl: info.url,
      title: info.title,
    });
    let data = {};
    try {
      data = await res.json();
    } catch (e) { /* body lỗi — xử lý theo status */ }
    if (!res.ok || !data.sessionId) {
      if (res.status === 400) return { error: "bad_link", status: res.status };
      if (res.status === 429) return { error: "rate_limited", status: res.status };
      if (res.status >= 500) return { error: "server_error", status: res.status };
      return { error: "api_failed", status: res.status };
    }
    tabs.set(tabId, {
      sessionId: data.sessionId,
      startedAt: data.startedAt,
      provider: data.provider || info.provider,
      url: info.url,
      lastSeen: Date.now(),
      queue: [],
      spans: [],
      captions: [],
      emptyStreak: 0,
    });
    persistTabs();
    setBadge(tabId, "REC", "#dc2626");
    pushSession(tabId, data.sessionId);
    return { sessionId: data.sessionId, reused: !!data.reused };
  } catch (e) {
    if (e.code === "NO_AUTH" || e.code === "UNAUTHORIZED") {
      if (!opts?.manual) notifyLoginRequired();
      return { error: "token_expired" };
    }
    // TypeError: Failed to fetch — mạng đứt hoặc thiếu host_permissions
    // (manifest) nên request bị chặn ngay từ extension.
    return { error: "network" };
  }
}

async function ensureSession(tabId, info, opts) {
  const r = await tryEnsureSession(tabId, info, opts);
  return r.sessionId || null;
}

function setAudioState(tabId, audioState) {
  const t = tabs.get(tabId);
  if (!t) return;
  t.audioState = Object.assign({ at: Date.now() }, audioState);
}

function replyToRecorder(port, message) {
  try {
    port.postMessage(message);
    return true;
  } catch {
    return false;
  }
}

async function startAudioCapture(tabId, tab) {
  if (tab.openingRecorder) return tab.openingRecorder;
  tab.openingRecorder = (async () => {
    if (tab.recorderTabId && ["starting", "web_recording", "saving"].includes(tab.audioState?.state)) {
      const existing = await chrome.tabs.get(tab.recorderTabId).catch(() => null);
      if (existing && (tab.audioState.state !== "starting" || Date.now() - tab.audioState.at < 45000)) {
        await chrome.tabs.update(existing.id, { active: true });
        return;
      }
      if (tab.captureRequested) throw new Error("Hãy mở lại trang ghi âm để lưu phiên hiện tại.");
    }
    if (tab.captureRequested) throw new Error("Hãy lưu phiên hiện tại trước khi ghi lại.");
    const { appOrigin } = await getSettings();
    const launch = crypto.randomUUID();
    setAudioState(tabId, { state: "starting" });
    const query = new URLSearchParams({
      extensionSessionId: tab.sessionId, capture: "tab", recorderExtension: chrome.runtime.id, recorderLaunch: launch,
    });
    const url = `${appOrigin}/live?${query}`;
    const previous = tab.recorderTabId && await chrome.tabs.get(tab.recorderTabId).catch(() => null);
    const recorder = previous && (tab.reuseRecorderTab || previous.url?.startsWith(`${appOrigin}/live?`))
      ? await chrome.tabs.update(previous.id, { url, active: true })
      : await chrome.tabs.create({ url });
    tab.reuseRecorderTab = false;
    tab.recorderLaunch = launch;
    tab.recorderTabId = recorder.id;
    await persistTabs();
  })().finally(() => { tab.openingRecorder = null; });
  return tab.openingRecorder;
}

// ---- Bắt đầu khi extension chưa có đăng nhập ----
// Token chỉ sống trong storage.session nên mất sau khi khởi động lại Chrome. Mở web để
// ExtensionBridge gửi token mới (hoặc để người dùng đăng nhập), rồi tự ghi đúng tab Meet đã chọn.
const PENDING_START_MS = 10 * 60 * 1000;

async function openWebThenStart(tabId) {
  const { appOrigin } = await getSettings();
  const { pendingStart } = await chrome.storage.session.get(["pendingStart"]);
  const opened = pendingStart && await chrome.tabs.get(pendingStart.webTabId).catch(() => null);
  // Save the request before loading the page, which may answer at once.
  const web = opened || await chrome.tabs.create({ url: "about:blank" });
  await chrome.storage.session.set({ pendingStart: { tabId, webTabId: web.id, at: Date.now() } });
  await chrome.tabs.update(web.id, { url: `${appOrigin}/`, active: true });
}

async function startTab(tabId, webTabId) {
  const tab = await chrome.tabs.get(tabId);
  const r = await tryEnsureSession(tabId, { url: tab.url, title: tab.title }, { manual: true });
  if (!r.sessionId) return { ok: false, reason: r.error || "api_failed", status: r.status };
  const t = tabs.get(tabId);
  if (webTabId && !t.captureRequested && t.audioState?.state !== "starting") {
    t.recorderTabId = webTabId;
    t.reuseRecorderTab = true;
  }
  try {
    await startAudioCapture(tabId, t);
  } catch (error) {
    setAudioState(tabId, { state: "capture_failed", detail: error.message });
    await persistTabs();
    return { ok: false, reason: "capture_failed" };
  }
  return { ok: true, sessionId: r.sessionId, reused: !!r.reused };
}

let resuming = false;
async function resumePendingStart() {
  if (resuming) return;
  resuming = true;
  try {
    const { pendingStart } = await chrome.storage.session.get(["pendingStart"]);
    if (!pendingStart) return;
    await chrome.storage.session.remove(["pendingStart"]);
    if (Date.now() - pendingStart.at > PENDING_START_MS) return;
    // The user closed the page: they no longer want this recording.
    if (!await chrome.tabs.get(pendingStart.webTabId).catch(() => null)) return;
    const result = await startTab(pendingStart.tabId, pendingStart.webTabId).catch(() => ({ ok: false }));
    if (!result.ok) {
      chrome.notifications.create("cn-start-failed", {
        type: "basic",
        iconUrl: "icons/icon128.png",
        title: "EzNoting chưa bắt đầu ghi âm",
        message: "Hãy quay lại tab Google Meet, mở extension và bấm Bắt đầu tab này lần nữa.",
      }).catch(() => {});
    }
  } finally {
    resuming = false;
  }
}

async function stopAudioCapture(tab) {
  if (tab.openingRecorder) await tab.openingRecorder.catch(() => {});
  if (tab.delivery) await tab.delivery;
  if (!tab.captureRequested) return null;
  // The page reconnects by itself after the service worker restarts.
  for (let i = 0; i < 20 && !(tab.recorderPort && tab.recorderReady); i++) {
    // Recorder page closed: its audio stays as a draft on the web dashboard.
    if (!await chrome.tabs.get(tab.recorderTabId).catch(() => null)) return null;
    await delay(500);
  }
  if (!tab.recorderPort || !tab.recorderReady) return { archiveFailed: true };
  return new Promise((resolve) => {
    const timer = setTimeout(() => finish({ archiveFailed: true }), 240000);
    function finish(result) {
      clearTimeout(timer);
      tab.resolveSave = null;
      resolve(result);
    }
    tab.resolveSave = finish;
    if (!replyToRecorder(tab.recorderPort, { type: "stop" })) finish({ archiveFailed: true });
  });
}

chrome.runtime.onConnectExternal.addListener((port) => {
  if (port.name !== "classnoting-recorder") return;
  let linked;
  let targetTabId;

  port.onMessage.addListener((msg) => {
    void (async () => {
      await tabsReady;
      if (msg.type === "hello") {
        const { appOrigin } = await getSettings();
        const senderUrl = new URL(port.sender?.url || "about:blank");
        if (senderUrl.origin !== appOrigin || senderUrl.pathname !== "/live" || port.sender?.frameId !== 0) return;
        for (const [tabId, tab] of tabs) {
          if (tab.recorderTabId !== port.sender?.tab?.id || tab.sessionId !== msg.sessionId || tab.recorderLaunch !== msg.launch) continue;
          linked = tab;
          targetTabId = tabId;
          tab.recorderPort = port;
          replyToRecorder(port, { type: "connected" });
          break;
        }
        return;
      }
      if (!linked || linked.recorderPort !== port) return;
      const tab = linked;
      if (msg.type === "ready") {
        tab.recorderReady = true;
        if (endingSessions.has(tab.sessionId) || tab.captureRequested || tab.delivery || tab.audioState?.state !== "starting") return;
        tab.delivery = (async () => {
          try {
            const streamId = await chrome.tabCapture.getMediaStreamId({
              targetTabId, consumerTabId: tab.recorderTabId,
            });
            tab.captureRequested = replyToRecorder(port, { type: "capture", streamId });
            if (!tab.captureRequested) throw new Error("Trang ghi âm đã ngắt kết nối.");
          } catch (error) {
            setAudioState(targetTabId, { state: "capture_failed", detail: error.message });
            replyToRecorder(port, { type: "capture_failed", detail: error.message });
          }
          await persistTabs();
        })().finally(() => { tab.delivery = null; });
      } else if (msg.type === "started" && tab.captureRequested) {
        setAudioState(targetTabId, { state: "web_recording" });
        await persistTabs();
      } else if (msg.type === "capture_failed" && tab.captureRequested) {
        tab.captureRequested = false;
        tab.resolveSave?.(null);
        setAudioState(targetTabId, { state: "capture_failed", detail: msg.detail });
        await persistTabs();
      } else if (msg.type === "saved" && typeof msg.meetingId === "string" && msg.meetingId) {
        if (tab.resolveSave) tab.resolveSave({ meetingId: msg.meetingId });
        // Saved after we stopped waiting (slow upload): close the session now.
        else await endSessionById(tab.sessionId);
      } else if (msg.type === "save_failed") {
        tab.resolveSave?.({ archiveFailed: true });
      } else if (msg.type === "finish") {
        const result = await endSessionById(tab.sessionId);
        if (result.error && tab.recorderPort) replyToRecorder(tab.recorderPort, { type: "finish_failed", reason: result.error });
      }
    })().catch(() => {});
  });

  port.onDisconnect.addListener(() => {
    if (!linked || linked.recorderPort !== port) return;
    linked.recorderPort = null;
    linked.recorderReady = false;
    linked.resolveSave?.({ archiveFailed: true });
  });
});

async function stopExtraTab(tabId) {
  const t = tabs.get(tabId);
  if (!t) return { ok: true, extraStopped: true };
  const stopped = await stopAudioCapture(t);
  if (stopped?.archiveFailed) return { ok: false, reason: "audio_pending" };
  if (t.flushing) await t.flushing;
  while (t.queue.length) {
    const before = t.queue.length;
    await flushTab(tabId);
    if (t.queue.length >= before) return { ok: false, reason: "pending_events" };
  }
  tabs.delete(tabId);
  await persistTabs();
  return { ok: true, extraStopped: true };
}

// ---- Kết thúc phiên của 1 tab ----
// Thứ tự bắt buộc: flush batch cuối TRƯỚC khi xóa khỏi map,
// vì flushTab thoát ngay khi không còn entry (mất batch cuối nếu xóa trước).
// Trả { meetingId, empty, counts } hoặc null khi không có gì để end.
async function endSession(tabId, reason) {
  const t = tabs.get(tabId);
  if (!t) return null;
  // Flush batch cuối TRƯỚC khi xóa entry (flushTab cần entry mới gửi được).
  await flushTab(tabId).catch(() => {});
  if (!t.sessionId) {
    tabs.delete(tabId);
    persistTabs();
    return { empty: true, counts: { segments: 0, chat: 0, participants: 0 } };
  }
  const r = await endSessionById(t.sessionId, reason);
  if (r && r.error) return r;
  if (r && r.meetingId) {
    const { appOrigin } = await getSettings();
    chrome.notifications.create(`cn-done-${t.sessionId}`, {
      type: "basic",
      iconUrl: "icons/icon128.png",
      title: "Đã kết xuất biên bản",
      message: `Mở ${appOrigin}/meeting/${r.meetingId} để xem. (${reason})`,
    }).catch(() => {});
  }
  return r;
}

// ---- Map tab→session chỉ sống trong RAM của service worker (MV3 kill SW lúc
// rảnh là mất). Persist + nạp lại để popup/bấm Kết thúc vẫn đúng sau restart.
async function persistTabs() {
  try {
    const dump = [...tabs.entries()].map(([tabId, t]) => ({
      tabId,
      sessionId: t.sessionId,
      provider: t.provider,
      url: t.url,
      startedAt: t.startedAt,
      queue: t.queue,
      audioState: t.audioState,
      speakerStatus: t.speakerStatus,
      rosterCount: t.rosterCount,
      activeSpeaker: t.activeSpeaker,
      micMuted: t.micMuted,
      recorderTabId: t.recorderTabId,
      recorderLaunch: t.recorderLaunch,
      captureRequested: t.captureRequested,
      sessionEnded: t.sessionEnded,
    }));
    await chrome.storage.session.set({ liveTabs: dump });
  } catch (e) { /* storage chưa sẵn — bỏ qua */ }
}

async function rehydrateTabs() {
  try {
    const s = await chrome.storage.session.get(["liveTabs"]);
    const dump = Array.isArray(s.liveTabs) ? s.liveTabs : [];
    const now = Date.now();
    for (const d of dump) {
      if (!d || !d.tabId || !d.sessionId) continue;
      // Cho heartbeat từ content script (15s) cơ hội gắn lại trước khi sweep xét.
      tabs.set(d.tabId, {
        sessionId: d.sessionId,
        startedAt: d.startedAt,
        provider: d.provider,
        url: d.url,
        lastSeen: now,
        queue: d.queue || [],
        spans: [],
        captions: [],
        audioState: d.audioState || null,
        recorderTabId: d.recorderTabId,
        recorderLaunch: d.recorderLaunch,
        captureRequested: d.captureRequested,
        sessionEnded: d.sessionEnded,
        speakerStatus: d.speakerStatus || {},
        rosterCount: Number.isFinite(d.rosterCount) ? d.rosterCount : undefined,
        activeSpeaker: d.activeSpeaker || "",
        micMuted: typeof d.micMuted === "boolean" ? d.micMuted : null,
        emptyStreak: 0,
        recovered: true,
      });
    }
  } catch (e) { /* bỏ qua */ }
}
const tabsReady = rehydrateTabs();

// Dựng entry nhẹ từ sessionId mà tab gửi kèm — dùng khi map RAM mất entry
// sau service worker restart. Trước đây CN_EVENTS rớt im lặng ở kiểm tra
// tabs.has, dữ liệu bốc hơi mà hai đầu đều tưởng ổn (thấy thực tế).
function attachLight(tabId, sessionId, extra) {
  if (!tabId || !sessionId) return null;
  const t = {
    sessionId,
    provider: (extra && extra.provider) || undefined,
    url: (extra && extra.url) || undefined,
    lastSeen: Date.now(),
    queue: [],
    spans: [],
    captions: [],
    emptyStreak: 0,
    reattached: true,
  };
  tabs.set(tabId, t);
  persistTabs();
  return t;
}

// Số heartbeat trống liên tiếp thì coi như selector hỏng (không đọc được gì
// dù tab Meet vẫn mở). 12 lần ≈ 3 phút.
const EMPTY_HEARTBEAT_LIMIT = 12;

function noteHeartbeat(tabId, t, msg) {
  t.lastSeen = Date.now();
  const empty = (msg.rosterCount || 0) === 0 && !msg.chatPanel && !msg.captionPanel;
  t.emptyStreak = empty ? (t.emptyStreak || 0) + 1 : 0;
  if ((t.emptyStreak || 0) >= EMPTY_HEARTBEAT_LIMIT) {
    chrome.action.setBadgeText({ text: "?", tabId }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ color: "#d97706", tabId }).catch(() => {});
  }
  return t.emptyStreak || 0;
}

// Heartbeat từ tab lạ (SW vừa restart, map trống): tự gắn lại session qua API
// (server dedupe theo URL nên trả đúng sessionId cũ), không cần user bấm gì.
async function recoverFromHeartbeat(tabId, msg) {
  if (!msg.url) return false;
  const { consent, autoStart } = await getSettings();
  if (!consent || !autoStart) return false;
  const auth = await getAuth();
  if (!auth) return false;
  try {
    const res = await apiFetch("/api/extension/session", {
      meetingUrl: msg.url,
      title: msg.title,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.sessionId) return false;
    tabs.set(tabId, {
      sessionId: data.sessionId,
      provider: data.provider || msg.provider,
      url: msg.url,
      lastSeen: Date.now(),
      queue: [],
      spans: [],
      captions: [],
      emptyStreak: 0,
      recovered: true,
    });
    persistTabs();
    setBadge(tabId, "REC", "#dc2626");
    pushSession(tabId, data.sessionId);
    return true;
  } catch (e) {
    return false;
  }
}

// ---- Nhận message từ content/offscreen/popup ----
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab?.id ?? msg.tabId;
  // Đánh dấu content còn sống (phục vụ tiêm chủ động khi content im lặng).
  if (
    sender.tab && typeof sender.tab.id === "number" && msg &&
    (msg.type === "CN_MEETING_STATE" || msg.type === "CN_EVENTS" ||
      msg.type === "CN_SPANS" || msg.type === "CN_HEARTBEAT")
  ) {
    const e = tabs.get(sender.tab.id);
    if (e) e.contentSeenAt = Date.now();
  }
  if (msg?.type === "CN_MEETING_STATE" && sender.tab?.id) {
    ensureSession(sender.tab.id, msg).then((sid) => sendResponse({ sessionId: sid }));
    return true;
  }
  if (msg?.type === "CN_EVENTS" && tabId) {
    let t = tabs.get(tabId);
    if (!t && msg.sessionId) t = attachLight(tabId, msg.sessionId, msg);
    if (!t) return;
    t.lastSeen = Date.now();
    let gotData = false;
    for (const ev of msg.events || []) {
      if (ev.kind === "participants") {
        t.participants = ev.participants;
        t.rosterCount = (ev.participants || []).length;
        t.queue.push({ kind: "participants", payload: ev.participants });
        if ((ev.participants || []).length > 0) gotData = true;
      } else if (ev.kind === "attendance") {
        for (const observation of ev.observations || []) t.queue.push({kind:"attendance",payload:observation});
        if ((ev.observations || []).length) gotData = true;
      } else if (ev.kind === "chat") {
        for (const m of ev.messages || []) t.queue.push({ kind: "chat", payload: m });
        if ((ev.messages || []).length > 0) gotData = true;
      } else if (ev.kind === "caption") {
        // Caption chỉ fusion tên cho ASR (offscreen đọc qua CN_GET_SPANS),
        // không đẩy lên API, không thành segment.
        for (const s of ev.captions || []) {
          if (!s || !String(s.text || "").trim()) continue;
          const line = { id: s.id, name: s.speaker || "", text: s.text, start: s.start, end: s.end, isSelf: s.isSelf === true };
          const existing = s.id && t.captions.findIndex(c => c.id === s.id);
          if (typeof existing === "number" && existing >= 0) t.captions[existing] = line;
          else t.captions.push(line);
          if (t.captions.length > 200) t.captions.splice(0, t.captions.length - 200);
        }
      } else if (ev.kind === "transcript") {
        for (const s of ev.segments || []) {
          t.queue.push({ kind: "transcript", payload: s });
        }
        if ((ev.segments || []).length > 0) gotData = true;
      }
    }
    // Có dữ liệu thật chảy về → reset cảnh báo selector + badge REC.
    if (gotData) {
      t.emptyStreak = 0;
      setBadge(tabId, "REC", "#dc2626");
    }
    persistTabs();
    if (t.queue.length >= 100) flushTab(tabId);
    sendResponse({ ok: true });
    return;
  }
  if (msg?.type === "CN_SPANS" && tabId) {
    let t = tabs.get(tabId);
    if (!t && msg.sessionId) t = attachLight(tabId, msg.sessionId, msg);
    if (!t) return;
    t.spans = (msg.spans || []).slice(-200);
    t.selfParticipant = msg.selfParticipant?.id && msg.selfParticipant?.name ? msg.selfParticipant : null;
    const last = t.spans[t.spans.length - 1];
    t.activeSpeaker = last && Date.now() / 1000 - last.end < 1.5 ? String(last.name || "") : "";
    return;
  }
  if (msg?.type === "CN_HEARTBEAT" && tabId) {
    let t = tabs.get(tabId);
    if (!t && msg.sessionId) {
      // Tab biết sessionId của mình → gắn lại trực tiếp, khỏi gọi API.
      t = attachLight(tabId, msg.sessionId, msg);
      t.rosterCount = Number.isFinite(msg.rosterCount) ? msg.rosterCount : 0;
      t.activeSpeaker = typeof msg.activeSpeaker === "string" ? msg.activeSpeaker : "";
      noteHeartbeat(tabId, t, msg);
      return;
    }
    if (t) {
      t.rosterCount = Number.isFinite(msg.rosterCount) ? msg.rosterCount : 0;
      t.activeSpeaker = typeof msg.activeSpeaker === "string" ? msg.activeSpeaker : "";
      noteHeartbeat(tabId, t, msg);
      return;
    }
    // Tab lạ (SW vừa restart): tự gắn lại session cũ, không cần user bấm gì.
    recoverFromHeartbeat(tabId, msg).then((ok) => {
      if (ok) sendResponse({ recovered: true });
    });
    return;
  }
  if (msg?.type === "CN_CAPTURE_CONTEXT") {
    Promise.all([getSettings(), getAuth()]).then(([settings, auth]) => sendResponse({ appOrigin: settings.appOrigin, idToken: auth?.idToken }));
    return true;
  }
  if (msg?.type === "CN_GET_SPANS" && msg.tabId && tabs.has(msg.tabId)) {
    const t = tabs.get(msg.tabId);
    sendResponse({ selfParticipant: t.selfParticipant || null, spans: t.spans.slice(-200), captions: t.captions.slice(-200), participants: t.participants || [] });
    return;
  }
  if (msg?.type === "CN_MANUAL_START" && msg.tabId) {
    (async () => {
      try {
        const result = await startTab(msg.tabId);
        if (result.reason === "no_auth" || result.reason === "token_expired") {
          await openWebThenStart(msg.tabId);
          sendResponse({ ok: true, waitingForWeb: true });
          return;
        }
        sendResponse(result);
      } catch (e) {
        sendResponse({ ok: false, reason: "error" });
      }
    })();
    return true;
  }
  if (msg?.type === "CN_MANUAL_END" && msg.tabId) {
    tabsReady.then(async () => {
      const target = tabs.has(msg.tabId) ? msg.tabId
        : [...tabs].find(([, tab]) => tab.recorderTabId === msg.tabId)?.[0];
      if (tabs.get(target)?.extraTab) return stopExtraTab(target);
      const result = await endSession(target, "bấm tay");
      return result && !result.error
        ? { ok: true, ...result }
        : { ok: false, reason: result?.error || "no_session" };
    }).then(sendResponse).catch(() => sendResponse({ ok: false, reason: "error" }));
    return true;
  }
  // Kết thúc 1 session theo id (dọn được cả phiên mồ côi trong popup "kết thúc tất cả").
  if (msg?.type === "CN_END_SESSION" && msg.sessionId) {
    endSessionById(msg.sessionId, "bấm tay").then((r) => {
      if (r && !r.error) sendResponse({ ok: true, ...r });
      else sendResponse({ ok: false, reason: (r && r.error) || "api_failed", status: r && r.status });
    });
    return true;
  }
  // Đổi tên phiên của tab (popup) — meeting kết xuất sau mang tên đã sửa.
  if (msg?.type === "CN_RENAME_SESSION" && msg.tabId && msg.title) {
    (async () => {
      try {
        const t = tabs.get(msg.tabId);
        if (!t || !t.sessionId) {
          sendResponse({ ok: false, reason: "no_session" });
          return;
        }
        const res = await apiFetch("/api/extension/rename", {
          sessionId: t.sessionId,
          title: String(msg.title).slice(0, 120),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) sendResponse({ ok: true, title: data.title });
        else sendResponse({ ok: false, reason: "api_failed", status: res.status });
      } catch (e) {
        sendResponse({ ok: false, reason: "network" });
      }
    })();
    return true;
  }
  // Liệt kê phiên live của user (popup "kết thúc tất cả").
  if (msg?.type === "CN_LIST_SESSIONS") {
    (async () => {
      try {
        const res = await apiFetch("/api/extension/sessions", undefined, "GET");
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) sendResponse({ ok: true, sessions: data.sessions || [] });
        else sendResponse({ ok: false, reason: "api_failed", status: res.status });
      } catch (e) {
        if (e.code === "NO_AUTH" || e.code === "UNAUTHORIZED") {
          sendResponse({ ok: false, reason: "no_auth" });
        } else {
          sendResponse({ ok: false, reason: "network" });
        }
      }
    })();
    return true;
  }
  if (msg?.type === "CN_GET_STATE") {
    Promise.all([getSettings(), getAuth(), tabsReady]).then(([settings, auth]) => {
      sendResponse({
        codeVersion: CODE_VERSION,
        consent: settings.consent,
        autoStart: settings.autoStart,
        appOrigin: settings.appOrigin,
        authed: !!auth,
        email: auth?.email,
        liveTabs: [...tabs.entries()].map(([id, t]) => ({
          tabId: id,
          sessionId: t.sessionId,
          provider: t.provider,
          // Cảnh báo selector cho popup: không đọc được gì quá lâu.
          unhealthy: (t.emptyStreak || 0) >= EMPTY_HEARTBEAT_LIMIT,
          // Trạng thái lần đẩy cuối để popup hiện thay vì im lặng.
          lastFlush: t.lastFlush || null,
          // Trạng thái thu audio realtime (offscreen báo về).
          audioState: t.audioState || null,
          captureRequested: Boolean(t.captureRequested),
          recorderTabId: t.recorderTabId,
          speakerStatus: t.speakerStatus || {},
          rosterCount: Number.isFinite(t.rosterCount) ? t.rosterCount : (t.participants || []).length,
          activeSpeaker: t.activeSpeaker || "",
          micMuted: typeof t.micMuted === "boolean" ? t.micMuted : null,
        })),
      });
    });
    return true;
  }
  if (msg?.type === "CN_SET_SETTINGS") {
    const patch = {};
    if (typeof msg.appOrigin === "string") {
      const origin = msg.appOrigin.trim() ? getAllowedAppOrigin(msg.appOrigin) : DEFAULT_APP_ORIGIN;
      if (!origin) {
        sendResponse({ ok: false });
        return false;
      }
      patch.appOrigin = origin;
    }
    if (typeof msg.autoStart === "boolean") patch.autoStart = msg.autoStart;
    if (typeof msg.consent === "boolean") patch.consent = msg.consent;
    chrome.storage.sync.set(patch).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  }
  // Trạng thái thu audio realtime do offscreen báo về (để popup hiện,
  // khỏi mù như trước: ASR im lặng mà không ai biết vì sao).
  if (msg?.type === "CN_AUDIO_STATE" && tabId) {
    let t = tabs.get(tabId);
    if (!t && msg.sessionId) t = attachLight(tabId, msg.sessionId, msg);
    if (t) {
      t.audioState = {
        ...(t.audioState || {}),
        state: msg.state || "unknown",
        detail: msg.detail || "",
        finals: msg.finals || 0,
        lastFinalAt: msg.lastFinalAt || 0,
        at: Date.now(),
      };
      if (typeof msg.micCapture === "string") t.audioState.micCapture = msg.micCapture;
      if (msg.speakerStatus && typeof msg.speakerStatus === "object") {
        t.speakerStatus = { ...(t.speakerStatus || {}), ...msg.speakerStatus };
      }
      persistTabs();
      t.lastSeen = Date.now();
    }
    return;
  }
  if (msg?.type === "CN_PING") {
    sendResponse({ ok: true, pong: true, time: Date.now() });
    return;
  }
  // Chuyển tiếp yêu cầu chẩn đoán DOM tới tab Meet (bất đồng bộ).
  if (msg?.type === "CN_DIAG_REQUEST" && msg.tabId) {
    chrome.tabs.sendMessage(msg.tabId, { type: "CN_DIAG" }).then(
      (res) => sendResponse(res || { ok: false, reason: "no_response" }),
      () => sendResponse({ ok: false, reason: "no_content_script" })
    );
    return true;
  }
  // Chẩn đoán: trả lời mọi message lạ để console không treo pending
  // (trước đây message không khớp type nào thì promise treo vĩnh viễn).
  try {
    sendResponse({ ok: false, error: "unknown_message", type: msg?.type });
  } catch (e) { /* sender đã đóng kênh */ }
});

// Rời phòng: tab đóng → end; heartbeat quá hạn → end.
// Tab phụ (extraTab, vd tab YouTube đang share) đóng thì chỉ dừng thu của nó,
// KHÔNG end cả session.
// Bắt thêm tiếng tab khác vào cùng session ("＋ tab này" trong popup):
// gesture bấm nút cho activeTab hiệu lực. Dùng khi share màn hình có tiếng —
// tiếng share phát ở tab nguồn, không qua tab Meet.
chrome.tabs.onRemoved.addListener((tabId) => {
  const t = tabs.get(tabId);
  if (!t) return;
  if (t.extraTab) {
    stopExtraTab(tabId).catch(() => {});
    return;
  }
  endSession(tabId, "đóng tab");
});

// Tiêm chủ động content script: tab Meet load xong mà quá 30s không thấy
// content nói gì (auto-inject trượt / tab chưa F5 sau unpack) thì tiêm trực tiếp
// shared → platforms → content. Không còn phụ thuộc "nhớ F5".
const injectedAt = new Map();
const MEET_ROOM_RE = /^https:\/\/(www\.)?meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3}|lookup\/[\w-]+)/i;
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if ((changeInfo.status !== "complete" && !changeInfo.url) || !tab.url || !MEET_ROOM_RE.test(tab.url)) return;
  const lastInject = injectedAt.get(tabId) || 0;
  if (Date.now() - lastInject < 30000) return;
  const t = tabs.get(tabId);
  if (t && t.contentSeenAt && Date.now() - t.contentSeenAt < 30000) return;
  injectedAt.set(tabId, Date.now());
  chrome.scripting
    .executeScript({
      target: { tabId },
      files: ["src/shared.js", "src/platforms.js", "src/content.js"],
    })
    .catch(() => {});
});
chrome.tabs.onRemoved.addListener((tabId) => {
  injectedAt.delete(tabId);
});

chrome.alarms.create("cn-sweep", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== "cn-sweep") return;
  const now = Date.now();
  tabs.forEach((t, tabId) => {
    // Tab phụ không heartbeat (không content script) → bỏ qua sweep.
    if (t.extraTab) return;
    if (now - t.lastSeen > HEARTBEAT_TIMEOUT_MS) endSession(tabId, "mất tín hiệu");
  });
});
