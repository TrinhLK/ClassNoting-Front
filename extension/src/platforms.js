/* eslint-disable */
/**
 * platforms.js — Bộ scrape DOM Google Meet (best-effort, nhiều lớp fallback).
 * PHẠM VI: chỉ Google Meet (Zoom/MS Teams đã loại khỏi sản phẩm).
 * Platform expose: scrapeRoster(), observeChat(cb), observeCaptions(cb),
 * sampleActiveSpeaker(), kèm selfCheck() đếm selector trúng để báo hỏng về backend.
 * Ghi chú: Google đổi DOM thường xuyên — khi selfCheck rớt 0,
 * content.js gửi sự kiện {kind:'health'} để backend cảnh báo.
 */
(function (global) {
  "use strict";

  function visibleText(el) {
    if (!el) return "";
    const t = (el.innerText || el.textContent || "").trim().replace(/\s+/g, " ");
    return t;
  }

  function firstMatch(selectors, root) {
    const doc = root || document;
    for (const sel of selectors) {
      try {
        const el = doc.querySelector(sel);
        if (el) return { el, sel };
      } catch (e) { /* selector lỗi — thử cái tiếp */ }
    }
    return { el: null, sel: null };
  }

  function allMatches(selectors, root) {
    const docs = root ? [root] : [document];
    // Meet moves its mic controls and captions into document Picture-in-Picture
    // when the user switches tabs. Read that same-origin document as well.
    if (!root) {
      try {
        const pip = global.documentPictureInPicture?.window?.document;
        if (pip && pip !== document) docs.unshift(pip);
      } catch { /* inaccessible PiP: keep fail-closed mic behavior */ }
    }
    const out = [];
    for (const sel of selectors) {
      try {
        docs.forEach(doc => doc.querySelectorAll(sel).forEach((el) => {
          if (!out.includes(el)) out.push(el);
        }));
      } catch (e) { /* bỏ qua */ }
    }
    return out;
  }

  // ================= GOOGLE MEET =================
  const meet = {
    id: "meet",
    // Header/section trong panel People — không phải tên người.
    ROSTER_BLOCKLIST: [
      "in the meeting", "contributors", "waiting to join", "waiting to be admitted",
      "waiting for", "admit", "all muted", "muted", "presenting", "presentation",
      "people", "mọi người", "trong cuộc họp", "đang chờ", "chờ được duyệt",
      "tắt tiếng", "đang trình bày", "you", "search for people", "tìm kiếm",
    ],
    cleanRosterName(raw) {
      if (!raw) return "";
      // Lấy dòng đầu, bỏ hậu tố "(You)"/"(Bạn)".
      let name = String(raw).split("\n")[0].trim().replace(/\s*\((you|bạn)\)\s*$/i, "").trim();
      if (!name || name.length > 120) return "";
      if (/^(arrow_back|close)$/i.test(name)) return "";
      if (/^\d+$/.test(name)) return "";
      // Tên bị nhân đôi do gộp text ("Trình Lê Khánh Trình Lê Khánh", độ dài lẻ
      // 2n+1 nên so nửa chuỗi không bao giờ khớp) → rút về một bằng regex.
      const doubled = name.match(/^(.+?)\s+\1$/i);
      if (doubled) name = doubled[1].trim();
      const low = name.toLowerCase();
      // "you" phải khớp nguyên từ (tránh loại tên chứa "you" như "Young").
      if (/\byou\b/.test(low)) return "";
      if (meet.ROSTER_BLOCKLIST.some((b) => b !== "you" && low.includes(b))) return "";
      return name;
    },
    // Bóc tên từ node item: duyệt từng con theo thứ tự, con nào sạch thì lấy.
    // (textContent gộp "Tên"+"Role" thành một chuỗi không tách được — test bắt được.)
    firstNameIn(el) {
      if (!el || el.nodeType !== 1) return "";
      const kids = el.childNodes;
      for (let i = 0; i < kids.length; i++) {
        const k = kids[i];
        if (k.nodeType === 3) {
          const lines = String(k.textContent || "").split("\n");
          for (const line of lines) {
            const c = meet.cleanRosterName(line);
            if (c) return c;
          }
        } else if (k.nodeType === 1) {
          try {
            if (k.matches('input, button, [role="button"], svg, img, video')) continue;
          } catch (e) { /* tiếp tục */ }
          const c = meet.cleanRosterName(k.textContent || "");
          if (c) return c;
        }
      }
      return "";
    },
    scrapeRoster() {
      const names = [];
      const seen = new Set();
      const push = (name, id) => {
        const clean = meet.cleanRosterName(name);
        if (clean && !seen.has(id || clean.toLowerCase())) {
          seen.add(id || clean.toLowerCase());
          names.push(id ? { name: clean, id } : { name: clean });
        }
      };
      // Lớp 1: tile video (ổn định nhất khi không present).
      // Diag thực tế: tile [data-participant-id] tồn tại nhưng overlay/aria-label
      // trống — tên ("Trịnh Lê Khánh") nằm ở container cha, dưới video.
      try {
        const tiles = allMatches(["[data-participant-id]"]);
        for (const t of tiles) {
          if (t.closest('[aria-hidden="true"], [hidden]')) continue;
          const pid = t.getAttribute("data-participant-id");
          const label = t.getAttribute("aria-label") || "";
          const overlay = t.querySelector("[data-self-name], [class*='name' i], span.notranslate:not([aria-hidden='true'])");
          let name = meet.cleanRosterName(visibleText(overlay)) || meet.cleanRosterName(label);
          if (!name && t.matches('[role="listitem"], li')) name = meet.firstNameIn(t);
          if (!name.trim() && t.parentElement) {
            try {
              const sib = t.parentElement.querySelector("[data-self-name], [class*='name' i]");
              name = sib ? visibleText(sib) : "";
            } catch (e2) { /* bỏ qua */ }
          }
          if (!name.trim() && t.parentElement) {
            // Text gộp của container cha thường chỉ còn lại tên (đã qua blocklist);
            // chặn text dài (chứa cả control) để khỏi thành rác.
            const parentText = visibleText(t.parentElement);
            if (parentText && parentText.length <= 60) name = parentText;
          }
          push(name, pid);
        }
      } catch (e) { /* DOM lạ */ }
      // Participant IDs are stronger evidence than text from panel controls.
      // Meet's People header can contain icon-only buttons and visitor badges;
      // never append those as extra people when native IDs are available.
      if (names.some(person => person.id)) return names;
      // Lớp 2: panel People (sống sót khi đang present / tile thu gọn).
      // Diag thực tế: selector vớ nhầm ô search input — bỏ qua input/button.
      try {
        const panels = allMatches([
          '[aria-label*="People" i]',
          '[aria-label*="Mọi người" i]',
          '[data-panel-id*="people" i]',
          '[data-tab-id*="people" i]',
        ]).filter((el) => {
          try {
            return !el.matches('input, button, [role="button"]');
          } catch (e) { return true; }
        });
        for (const panel of panels) {
          // Meet có thể render participant rows thành button thay vì
          // listitem. Không loại role=button ở cấp row: nút mute/menu con sẽ
          // bị lọc ở firstNameIn/cleanRosterName phía dưới.
          const items = panel.querySelectorAll('[role="listitem"], li, [data-participant-id], [role="button"], button');
          items.forEach((it) => {
            if (it.matches('input, [role="menuitem"]')) return;
            push(meet.firstNameIn(it) || it.getAttribute("aria-label") || visibleText(it));
          });
          if (items.length === 0) {
            // Panel dạng flat text — tách theo dòng, lọc qua blocklist.
            visibleText(panel).split("\n").forEach((line) => push(line));
          }
        }
      } catch (e) { /* DOM lạ */ }
      // Một số bản Meet chỉ render heading "People"; panel không có aria-label
      // và từng participant row là button. Tìm danh sách từ heading đang thấy,
      // leo tối đa 5 tầng và chỉ nhận ancestor cho ra ít nhất 2 tên hợp lệ.
      try {
        const headings = [...document.querySelectorAll('[role="heading"], h1, h2, h3')]
          .filter((el) => /^(people|mọi người)$/i.test(visibleText(el).trim()));
        for (const heading of headings) {
          let ancestor = heading.parentElement;
          for (let depth = 0; ancestor && depth < 5; depth++, ancestor = ancestor.parentElement) {
            const before = names.length;
            ancestor.querySelectorAll('[role="listitem"], li, [data-participant-id], [role="button"], button')
              .forEach((row) => {
                if (row.matches('input, [role="menuitem"]')) return;
                push(meet.firstNameIn(row) || row.getAttribute("aria-label") || visibleText(row));
              });
            if (names.length - before >= 2) break;
          }
        }
      } catch (e) { /* DOM lạ */ }
      return names;
    },
    attendanceSnapshot() {
      const participants = meet.scrapeRoster();
      const buttons = allMatches(['button[aria-label], [role="button"][aria-label]']);
      const counts = buttons.filter(b => /^(people|người tham gia)(?:\s|$|[,·-])/i.test(b.getAttribute('aria-label') || ''))
        .map(b => ((b.getAttribute('aria-label') || '') + ' ' + visibleText(b)).match(/\d+/)?.[0]).filter(Boolean).map(Number);
      const ids = new Set(participants.filter(p => p.id).map(p => p.id));
      return {participants, complete: counts.length > 0 && counts.every(n => n === ids.size) && participants.every(p => p.id) && ids.size > 0};
    },
    selfName() {
      // Meet's local caption uses "You"; match its avatar to the named tile,
      // so the signed-in web-app owner is not mistaken for the Meet account.
      const avatarKey = img => {
        try { const url = new URL(img.src); return url.origin + url.pathname; } catch { return ""; }
      };
      const local = [...document.querySelectorAll('.nMcdL')].find(row => /^(you|bạn)$/i.test(visibleText(row.querySelector('.NWpY1d'))));
      const avatar = local?.querySelector('img');
      if (!avatar) return "";
      const key = avatarKey(avatar);
      const matches = [...document.querySelectorAll('[data-participant-id]')].filter(tile =>
        [...tile.querySelectorAll('img')].some(img => key && avatarKey(img) === key));
      if (matches.length !== 1) return "";
      return meet.cleanRosterName(visibleText(matches[0].querySelector('[data-self-name], span.notranslate:not([aria-hidden="true"])')));
    },
    chatRoot() {
      // Panel chat (label VI + EN). QUAN TRỌNG: loại nút bấm — selector
      // '[aria-label*="Chat"]' từng vớ nhầm nút mở panel (BUTTON.VYBDae...)
      // khiến observer gắn vào cái nút và không bao giờ thấy tin nhắn.
      // Meet có thể render aria-live/role=log cho nội dung khác; nếu composer
      // đang có mặt thì panel tìm được từ ô nhập là neo chính xác nhất.
      const anchored = meet.chatRootFromAnchor();
      if (anchored) return anchored;
      const candidates = allMatches([
        '[role="log"]',
        '[aria-label*="tin nhắn trong cuộc gọi" i]',
        '[aria-label*="in-call messages" i]',
        '[aria-label*="Chat" i]',
      ]).filter((el) => {
        try {
          if (el.matches('button, [role="button"], [role="menuitem"]')) return false;
          if (el.closest('button, [role="button"]')) return false;
        } catch (e) { /* matches lỗi — giữ lại xét tiếp */ }
        return true;
      });
      // Ưu tiên container đang chứa tin nhắn thật.
      for (const el of candidates) {
        try {
          if (el.querySelector('[role="listitem"], li, [data-message-id]')) return el;
        } catch (e) { /* bỏ qua */ }
      }
      // Chỉ chọn root chung khi tìm được block parse được; không gắn nhầm
      // observer vào log khác (ví dụ captions/notice "Continuous chat is off").
      for (const el of candidates) {
        try {
          const blocks = meet.findChatBlocks(el);
          if (blocks.some((block) => meet.parseChatBlock(block, [], "Bạn"))) return el;
        } catch (e) { /* thử ứng viên khác */ }
      }
      return null;
    },
    // Token UI của Meet — không bao giờ là nội dung tin nhắn.
    CHAT_UI_TOKENS: [
      "chat", "chat_bubble", "chat_bubble_outline", "chat_off",
      "send", "send message", "close", "chat_options", "more", "reply", "react",
    ],
    // Tìm root panel chat từ ô nhập tin nhắn (neo aria-label ổn định hơn class
    // sinh tự động của Meet). Leo từ textbox lên, chọn ancestor thấp nhất vừa
    // chứa nhánh composer vừa chứa nhánh text đáng kể (khu vực list tin nhắn).
    // Có cache + validate isConnected. Pure theo DOM — test được.
    // Tìm ô nhập tin nhắn (neo để leo lên panel chat). Dùng chung cho
    // chatRootFromAnchor và diag — khỏi lệch nhau.
    findChatAnchor() {
      try {
        const all = document.querySelectorAll("textarea, input, [role='textbox'], [contenteditable='true'], [aria-label], [placeholder], [title]");
        let hiddenFallback = null;
        for (const el of all) {
          if (!el.getAttribute || el.matches('button, [role="button"]')) continue;
          const label = el.getAttribute("aria-label") || "";
          const holder = el.getAttribute("placeholder") || "";
          const title = el.getAttribute("title") || "";
          if (!/send (?:a )?message|gửi (?:một )?tin nhắn|message everyone|nhắn tin cho mọi người/i.test(label + " " + holder + " " + title)) continue;
          let hidden = false;
          try {
            hidden = !!el.closest('[aria-hidden="true"]');
            let ancestor = el;
            while (!hidden && ancestor && ancestor !== document.body) {
              const style = global.getComputedStyle ? global.getComputedStyle(ancestor) : null;
              hidden = !!(style && (style.display === "none" || style.visibility === "hidden"));
              ancestor = ancestor.parentElement;
            }
          } catch (e) { /* thiếu layout engine: coi là chưa biết */ }
          if (!hidden) return el;
          if (!hiddenFallback) hiddenFallback = el;
        }
        return hiddenFallback;
      } catch (e) { /* bỏ qua */ }
      return null;
    },
    chatRootFromAnchor() {
      try {
        if (meet._anchor && !meet._anchor.isConnected) meet._anchor = null;
        // Re-resolve the visible composer each poll: Meet may leave the old
        // input mounted but hidden after the user closes/reopens the panel.
        let anchor = meet.findChatAnchor();
        if (anchor) meet._anchor = anchor;
        else anchor = meet._anchor && meet._anchor.isConnected ? meet._anchor : null;
        if (!anchor) return null;
        // Meet can keep a hidden/stale composer mounted while replacing the
        // visible chat panel. Never reuse a cached panel unless it still owns
        // the current composer anchor.
        // Re-evaluate the heading: a panel cached during SPA rendering may
        // have been only the composer before the real header was mounted.
        meet._chatPanel = null;
        // The current Meet chat has a separate aria-live message list and composer.
        // Select their common panel, never the send-button toolbar.
        let panel = anchor.parentElement;
        for (let depth = 0; panel && panel !== document.body && depth < 12; depth++, panel = panel.parentElement) {
          if ([...panel.querySelectorAll('h2, [role="heading"]')].some(heading => /^(in-call messages|tin nhắn trong cuộc gọi)$/i.test(visibleText(heading).trim()))) {
            meet._chatPanel = panel;
            return panel;
          }
        }
        // Prefer the ancestor containing actual message records over a composer toolbar.
        let candidate = anchor.parentElement;
        for (let depth = 0; candidate && candidate !== document.body && depth < 12; depth++, candidate = candidate.parentElement) {
          if (candidate.querySelector('[data-message-id], [data-message-text], [data-message-content]')) {
            meet._chatPanel = candidate;
            return candidate;
          }
        }
        let el = anchor.parentElement;
        for (let i = 0; i < 8 && el && el.tagName && el.tagName !== "BODY"; i++) {
          let composerKid = null;
          let listKid = null;
          const kids = el.children || [];
          for (const k of kids) {
            try {
              if (k.contains && k.contains(anchor)) {
                composerKid = k;
                continue;
              }
              if (visibleText(k).length >= 10) listKid = k;
            } catch (e) { /* bỏ qua */ }
          }
          if (composerKid && listKid) {
            meet._chatPanel = el;
            return el;
          }
          el = el.parentElement;
        }
      } catch (e) { /* bỏ qua */ }
      return null;
    },
    parseChatNode(node, root, rosterNames) {
      if (!node || node.nodeType !== 1) return null;
      // Bỏ qua nút/menu/tooltip — nguồn rác "chat"/"chat_bubble" đã thấy thực tế.
      try {
        if (node.closest('button, [role="button"], [role="menu"], [role="menuitem"], [role="tooltip"], [aria-hidden="true"]')) return null;
      } catch (e) { /* closest lỗi — tiếp tục */ }
      const record = node.closest('[data-message-id]');
      if (record && (!root || root.contains(record))) return meet.parseChatBlock(record, rosterNames, "Bạn");
      // Cấp block khi biết root: leo từ leaf lên tới con trực tiếp của root.
      // Không root (đường cũ) thì parse ngay tại node.
      let block = node;
      if (root) {
        let el = node;
        let depth = 0;
        while (el && el.parentElement && el.parentElement !== root && depth < 8) {
          el = el.parentElement;
          depth++;
        }
        if (el && el !== root) block = el;
      }
      // Tin nhắn Meet: thử data-message-text rồi fallback text chung.
      const textEl =
        block.querySelector?.("[data-message-text]") || block;
      const text = visibleText(textEl);
      if (!text || text.length < 2 || text.length > 2000) return null;
      if (meet.CHAT_UI_TOKENS.includes(text.toLowerCase())) return null;
      // Sender trong block trước.
      let sender = "";
      try {
        const se = block.querySelector?.("[data-sender-name]");
        sender = se ? (se.getAttribute("data-sender-name") || visibleText(se)) : "";
      } catch (e) { /* bỏ qua */ }
      let body = text;
      if (sender) {
        // Bỏ phần tên khỏi body (ưu tiên tiền tố, rồi lần xuất hiện đầu).
        if (text.toLowerCase().startsWith(sender.toLowerCase())) {
          body = text.slice(sender.length).trim().replace(/^:\s*/, "");
        } else {
          const idx = text.indexOf(sender);
          body = idx >= 0 ? (text.slice(0, idx) + " " + text.slice(idx + sender.length)).trim() : text;
        }
      } else if (root) {
        // Ở cấp block thì BẮT BUỘC có sender (ô composer "Send a message"
        // không sender → rớt đúng). Đường cũ không root giữ fallback "Khách".
        sender = meet.senderOfChatText(text, rosterNames);
        if (!sender) return null;
        body = text.slice(sender.length).trim().replace(/^:\s*/, "");
      } else {
        // Đường cũ: giữ tương thích.
        const scope = node.closest?.('[data-message-id], [role="listitem"], li') || node.parentElement || node;
        let senderEl = null;
        try {
          senderEl = scope.querySelector?.("[data-sender-name]");
        } catch (e) { /* bỏ qua */ }
        const s2 = senderEl ? visibleText(senderEl) : "";
        if (!s2 && /^[a-z][a-z0-9_]{1,40}$/.test(text)) return null;
        if (s2 && text === s2) return null;
        return { text, sender: s2 || "Khách" };
      }
      // Bỏ timestamp đuôi ("10:38 PM") và kiểm tra rác cuối.
      body = body.replace(/\s+\d{1,2}:\d{2}(\s*[AP]M)?\s*$/i, "").trim();
      if (!body || meet.CHAT_UI_TOKENS.includes(body.toLowerCase())) return null;
      if (/^\((you|bạn)\)$/i.test(body)) return null;
      if (sender && body === sender) return null;
      return { text: body, sender: sender || "Khách" };
    },
    captionRoot() {
      const chat = meet.chatRoot();
      // Loại nút bấm (nút toggle CC có aria-label "Captions" — từng vớ nhầm
      // BUTTON khiến observer sống giả), ưu tiên vùng có chữ thật phi-status.
      const candidates = allMatches([
        '[aria-label*="Phụ đề" i]',
        '[aria-label*="Captions" i]',
        '[aria-live="polite"]',
      ]).filter((el) => {
        try {
          if (chat && (chat.contains(el) || el.contains(chat))) return false;
          if (el.matches('button, [role="button"]')) return false;
          if (el.closest('button, [role="button"]')) return false;
        } catch (e) { /* giữ lại xét tiếp */ }
        return true;
      });
      for (const el of candidates) {
        try {
          const t = visibleText(el);
          if (t && !meet.CAPTION_STATUS_PATTERNS.some((re) => re.test(t))) return el;
        } catch (e) { /* bỏ qua */ }
      }
      return candidates[0] || null;
    },
    // Text hệ thống của Meet — không phải lời nói (đã thấy "closed_caption_off" lọt vào transcript).
    CAPTION_STATUS_PATTERNS: [
      /closed.?captions?/i,
      /captions?\s+(off|disabled|unavailable)/i,
      /phụ đề.*(tắt|không khả dụng)/i,
      /live captions?/i,
      /turn (on|off) captions?/i,
    ],
    parseCaptionNode(node, rosterNames) {
      if (!node || node.nodeType !== 1) return null;
      try {
        if (node.closest('button, [role="button"], [role="menu"], [aria-hidden="true"]')) return null;
      } catch (e) { /* tiếp tục */ }
      const row = node.closest('.nMcdL') || [...node.querySelectorAll('.nMcdL')].at(-1);
      if (row) {
        const name = visibleText(row.querySelector('.NWpY1d'));
        const text = visibleText(row.querySelector('.ygicle'));
        return name && text ? { name, text } : null;
      }
      const text = visibleText(node);
      if (!text || text.length < 3 || text.length > 2000) return null;
      if (meet.CAPTION_STATUS_PATTERNS.some((re) => re.test(text))) return null;
      if (/^(arrow_downward\s*)?jump to bottom$/i.test(text)) return null;
      // Meet render "Tên: nội dung" trong caption.
      const m = text.match(/^([^:]{1,60}):\s+(.+)$/s);
      if (m) {
        const name = m[1].trim();
        // Tên chứa từ hệ thống → vẫn là status, bỏ.
        if (meet.CAPTION_STATUS_PATTERNS.some((re) => re.test(name))) return null;
        return { name, text: m[2].trim() };
      }
      // Meet mới render "Tên nội dung" KHÔNG dấu hai chấm (thấy thực tế:
      // "You Giữ lại nha..."). Khớp tiền tố tên trong roster (lấy khớp dài nhất).
      const stripped = meet.stripSpeakerPrefix(text, rosterNames);
      if (stripped.name) return { name: stripped.name, text: stripped.body };
      // Không bóc được tên mà text lại nhắc tới caption → status, bỏ.
      if (/caption/i.test(text)) return null;
      return { name: "", text };
    },
    // Key để so gộp caption: tước prefix tên roster + "You"/"Bạn".
    // Pure — test được.
    captionMergeKey(text, rosterNames) {
      const s = meet.stripSpeakerPrefix(String(text || ""), rosterNames);
      let body = s.name ? s.body : String(text || "");
      const m = body.match(/^(you|bạn)\s+(.+)$/i);
      if (m) body = m[2];
      return body.trim();
    },
    // Tìm các block tin nhắn trong panel chat. Tuyến 1: neo timestamp
    // ("10:49 AM" xuất hiện ở mỗi tin — thấy thực tế). Tuyến 2 (dự phòng khi
    // bubble không render giờ như ca "tes thử"): container "lá" có chữ —
    // parseChatBlock + dedupe phía gọi sẽ loại rác còn lại.
    // Trả về các element distinct. Pure theo DOM — test được.
    findChatBlocks(root) {
      const blocks = [];
      const seen = new Set();
      if (!root || root.nodeType !== 1) return blocks;
      const take = (el) => {
        if (el && !seen.has(el)) {
          seen.add(el);
          blocks.push(el);
        }
      };
      // Structured message records must win over timestamp/header heuristics.
      // A sender and time can live in a sibling header; parsing leaves loses the body.
      const records = [...root.querySelectorAll('[data-message-id]')].filter(el =>
        !el.matches('button, [role="button"]') && !el.closest('button, [role="button"]'));
      if (records.length) {
        records.forEach(record => { if (!records.some(other => other !== record && record.contains(other))) take(record); });
        return blocks;
      }
      // Current Meet can paint a bubble before attaching its message ID.
      // Wait for the record instead of emitting its anonymous leaf first.
      if (root.classList.contains('WUFI9b') || root.querySelector('.beTDc')) return blocks;
      // Tuyến 1: leo từ node giờ lên container hẹp nhất còn ≤600 ký tự.
      const TIME_RE = /\d{1,2}:\d{2}\s*[AP]M/i;
      try {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let node = walker.nextNode();
        let guard = 0;
        while (node && guard++ < 5000) {
          let text = "";
          try {
            text = node.textContent || "";
          } catch (e) { /* bỏ qua */ }
          if (TIME_RE.test(text)) {
            let el = node.parentElement;
            let depth = 0;
            while (el && el !== root && depth < 8) {
              const cleanFull = meet.chatTextWithoutUi(el);
              const nonTime = cleanFull.replace(/\d{1,2}:\d{2}\s*[AP]M/gi, "").replace(/\s+/g, " ").trim();
              const onlyHeader = /^(?:[^:]{1,80})\s+\d{1,2}:\d{2}\s*[AP]M$/i.test(cleanFull) &&
                el.parentElement && el.parentElement !== root &&
                [...el.parentElement.children].some(sibling => sibling !== el && visibleText(sibling));
              if (nonTime.length >= 2 && cleanFull.length <= 600 && !onlyHeader) {
                take(el);
                break;
              }
              if (cleanFull.length > 600) break;
              el = el.parentElement;
              depth++;
            }
          }
          try {
            node = walker.nextNode();
          } catch (e) {
            break;
          }
        }
      } catch (e) { /* bỏ qua */ }
      if (blocks.length > 0) return blocks;
      // Tuyến 2: không thấy giờ nào — duyệt DIV, giữ container "lá" có chữ
      // 2–400 ký tự, loại nhánh composer/header. parseChatBlock lọc tiếp.
      try {
        const all = root.querySelectorAll("div");
        let scanned = 0;
        for (const el of all) {
          if (scanned++ > 2000) break;
          try {
            if (el.closest('button, [role="button"], [role="tooltip"], [aria-hidden="true"]')) continue;
            if (el.matches('button, [role="button"], input, textarea, [role="textbox"]')) continue;
            // Nhánh chứa ô nhập = composer.
            if (el.querySelector('textarea, input, [role="textbox"], [contenteditable="true"]')) continue;
          } catch (e) { /* tiếp tục */ }
          const kids = el.children || [];
          let hasDivKidWithText = false;
          for (const k of kids) {
            if (k.tagName !== "DIV") continue;
            let kt = "";
            try {
              kt = visibleText(k);
            } catch (e) { /* bỏ qua */ }
            if (kt && kt.trim().length >= 2) {
              hasDivKidWithText = true;
              break;
            }
          }
          if (hasDivKidWithText) continue;
          let t = "";
          try {
            t = visibleText(el);
          } catch (e) { /* bỏ qua */ }
          if (!t || t.length < 2 || t.length > 400) continue;
          if (meet.chatTextWithoutUi(el).trim().length < 2) continue;
          take(el);
        }
      } catch (e) { /* bỏ qua */ }
      return blocks;
    },
    // Parse sender from explicit metadata or known roster names. Missing sender
    // stays unknown; never infer ownership from an absent label. Parse body
    // đã trừ timestamp. Trả null khi là UI (composer/header).
    // Pure theo DOM — test được.
    // Header/notice trong panel chat — không phải tin nhắn.
    CHAT_BLOCKLIST: [
      "in-call messages", "continuous chat", "let participants send",
      "pin a message", "send a message",
    ],
    // Meet sometimes places a system notice next to the timestamp inside the
    // same wrapper as a message. Remove the smallest notice-only subtree so
    // its text cannot cause the real message to be rejected as UI.
    chatTextWithoutUi(block) {
      if (!block || block.nodeType !== 1) return "";
      let copy;
      try { copy = block.cloneNode(true); } catch (e) { return visibleText(block); }
      try {
        const rootText = visibleText(copy).toLowerCase();
        const rootHasUi = meet.CHAT_BLOCKLIST.some((token) => rootText.includes(token));
        const childHasUiAtAll = [...copy.querySelectorAll("*")].some((el) => {
          const text = visibleText(el).toLowerCase();
          return meet.CHAT_BLOCKLIST.some((token) => text.includes(token));
        });
        if (rootHasUi && !childHasUiAtAll) return "";
        const nodes = [...copy.querySelectorAll("*")].reverse();
        for (const el of nodes) {
          const text = visibleText(el).toLowerCase();
          if (!text || !meet.CHAT_BLOCKLIST.some((token) => text.includes(token))) continue;
          const childHasUi = [...(el.children || [])].some((child) => {
            const childText = visibleText(child).toLowerCase();
            return meet.CHAT_BLOCKLIST.some((token) => childText.includes(token));
          });
          if (!childHasUi) el.remove();
        }
      } catch (e) { /* keep best-effort text */ }
      return visibleText(copy);
    },
    parseChatBlock(block, rosterNames, selfName) {
      if (!block || block.nodeType !== 1) return null;
      try {
        if (block.matches('button, [role="button"], input, textarea, [role="textbox"]')) return null;
        // Block chứa ô nhập = composer, không phải tin nhắn.
        if (block.querySelector('textarea, input, [role="textbox"], [contenteditable="true"]')) return null;
      } catch (e) { /* tiếp tục */ }
      const messageBody = block.querySelector('[data-message-text], [data-message-content], [jsname="dTKtvb"]');
      if (messageBody) {
        const text = visibleText(messageBody);
        if (!text) return null;
        const senderElement = block.matches('[data-sender-name]') ? block : block.querySelector('[data-sender-name]');
        const sender = senderElement && (senderElement.getAttribute('data-sender-name') || visibleText(senderElement));
        // Current Meet groups remote messages under a shared sender header.
        // The chmVPb bubble marks our own messages; absence of a name alone does not.
        const group = block.closest('.aops0b');
        const header = group?.querySelector('.HNucUd');
        const headerName = header && visibleText(header).replace(/\d{1,2}:\d{2}\s*[AP]M/gi, '').trim();
        const own = block.matches('.chmVPb') || !!block.querySelector('.chmVPb');
        const resolved = sender || (own ? (selfName || "Bạn") : headerName) || "Chưa xác định";
        // Meet paints optimistic records before attaching ownership/header
        // metadata. Wait rather than uploading an anonymous duplicate first.
        if (messageBody.matches('[jsname="dTKtvb"]') && resolved === "Chưa xác định") return null;
        return { text, sender: /^(you|bạn)$/i.test(resolved) ? (selfName || "Bạn") : resolved };
      }
      const TIME_RE = /\d{1,2}:\d{2}\s*[AP]M/i;
      let text = "";
      try {
        text = meet.chatTextWithoutUi(block);
      } catch (e) {
        return null;
      }
      if (!text || text.length < 2 || text.length > 2000) return null;
      const low = text.toLowerCase();
      if (meet.CHAT_UI_TOKENS.includes(low)) return null;
      if (meet.CHAT_BLOCKLIST.some((b) => low.includes(b))) return null;
      // Sender element trước.
      let sender = "";
      try {
        const se = block.querySelector("[data-sender-name]");
        sender = se ? (se.getAttribute("data-sender-name") || visibleText(se)) : "";
      } catch (e) { /* bỏ qua */ }
      if (!sender) {
        const header = [...block.children].find(child => /\d{1,2}:\d{2}\s*[AP]M/i.test(visibleText(child)) && child !== block.lastElementChild);
        if (header) {
          const headerText = visibleText(header);
          const match = headerText.match(/^(.{1,80}?)\s+\d{1,2}:\d{2}\s*[AP]M$/i);
          if (match && !/[/:]/.test(match[1])) sender = match[1].trim();
        }
      }
      if (!sender) sender = meet.senderOfChatText(text, rosterNames);
      if (!sender) {
        // Missing sender metadata does not prove that the owner sent this message.
        sender = "Chưa xác định";
      }
      // Body = text trừ sender đầu + timestamp.
      let body = text;
      if (body.toLowerCase().startsWith(sender.toLowerCase())) {
        body = body.slice(sender.length).trim().replace(/^:\s*/, "");
      }
      body = body.replace(/\d{1,2}:\d{2}\s*[AP]M/gi, " ").replace(/\s+/g, " ").trim();
      if (!body || meet.CHAT_UI_TOKENS.includes(body.toLowerCase())) return null;
      if (/^\((you|bạn)\)$/i.test(body)) return null;
      if (body === sender) return null;
      if (/^(you|bạn)$/i.test(sender)) sender = selfName || "Bạn";
      return { text: body, sender };
    },
    // Tên người gửi trong block chat: roster-prefix dài nhất → "Name:" → You/Bạn.
    // Trả "" khi không xác định được (block chat BẮT BUỘC có sender, nếu không là UI).
    // Pure — test được.
    senderOfChatText(text, rosterNames) {
      const t = String(text || "").trim();
      if (!t) return "";
      const stripped = meet.stripSpeakerPrefix(t, rosterNames);
      if (stripped.name) return stripped.name;
      // A colon in message content is not evidence of a sender name.
      const explicitSelf = t.match(/^(you|bạn):\s+/i);
      if (explicitSelf) return explicitSelf[1];
      const y = t.match(/^(you|bạn)\b\s+.+/i);
      if (y) return y[1];
      return "";
    },
    // Tước prefix "Tên " ở đầu câu (khớp dài nhất trong roster).
    // Trả { name, body }. Pure — test được.
    stripSpeakerPrefix(text, rosterNames) {
      const t = String(text || "");
      let best = "";
      if (Array.isArray(rosterNames)) {
        const low = t.toLowerCase();
        for (const n of rosterNames) {
          const nn = String(n || "").trim();
          if (!nn) continue;
          const nl = nn.toLowerCase();
          if ((low === nl || low.startsWith(nl + " ")) && nn.length > best.length) best = nn;
        }
      }
      if (best) {
        const rest = t.slice(best.length).trim();
        if (rest) return { name: best, body: rest };
      }
      return { name: "", body: t };
    },
    // Hai mảnh caption có gộp thành một câu không? So PHẦN THÂN (đã tước tên)
    // vì element tên của Meet nhấp nháy (có/không) giữa chừng — so cả tên như
    // cũ là mỗi lần nhấp nháy ngắt câu, stack từng mảnh (thấy thực tế).
    // Pure — test được.
    shouldMergeCaption(prev, next) {
      if (!prev || !next) return false;
      const a = String(prev.body || "").trim();
      const b = String(next.body || "").trim();
      if (!a || !b) return false;
      return a === b || b.startsWith(a) || a.startsWith(b);
    },
    enableSpeakerCaptions() {
      // Only enable once when recording starts; never toggle an already-on CC.
      const buttons = allMatches(['button[aria-label]', '[role="button"][aria-label]']);
      const button = buttons.find(el => /^(turn on captions|bật phụ đề)(\s|\(|$)/i.test(el.getAttribute('aria-label') || ''));
      if (button) { button.click(); return true; }
      return false;
    },
    selfParticipant() {
      const candidates = [];
      for (const tile of allMatches(['[data-participant-id]'])) {
        const label = tile.getAttribute('aria-label') || '';
        const marker = tile.querySelector('[data-self-name]');
        const selfLabel = /(?:\(|,|·)\s*(you|bạn)\s*\)?(?:$|[,·])/i.test(label);
        // Current Meet puts (You) in a separate roster span. The local tile
        // also uniquely exposes both camera reframe and background controls.
        const rosterSelf = tile.getAttribute('role') === 'listitem' &&
          [...tile.querySelectorAll('span')].some(el => /^\((you|bạn)\)$/i.test(visibleText(el)));
        const controls = [...tile.querySelectorAll('button[aria-label]')].map(el => el.getAttribute('aria-label') || '');
        const localControls = controls.some(label => /^(reframe|điều chỉnh khung hình)$/i.test(label)) &&
          controls.some(label => /^(backgrounds and effects|nền và hiệu ứng)$/i.test(label));
        if (!marker && !selfLabel && !rosterSelf && !localControls) continue;
        const raw = marker?.getAttribute('data-self-name') || (marker && visibleText(marker)) || label ||
          (localControls && visibleText(tile.querySelector('span.notranslate:not([aria-hidden="true"])'))) || '';

        const name = meet.cleanRosterName(raw);
        const id = tile.getAttribute('data-participant-id');
        if (id && name && !/^(you|bạn)$/i.test(name)) candidates.push({id, name});
      }
      const unique = [...new Map(candidates.map(p => [p.id, p])).values()];
      if (unique.length === 1) return unique[0];
      // Fallback: a local caption avatar matched uniquely to a named tile.
      const name = meet.selfName();
      const roster = meet.scrapeRoster().filter(p => p.name === name && p.id);
      return name && roster.length === 1 ? roster[0] : null;
    },
    activeParticipants() {
      const participants = new Map();
      const rendered = el => {
        for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
          if (node.hidden || node.getAttribute('aria-hidden') === 'true') return false;
          const style = node.ownerDocument.defaultView?.getComputedStyle(node);
          if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
        }
        return true;
      };
      // Observed in current Meet with captions/chat closed: these levels drive
      // the participant's audio ring and the three-bar volume indicator.
      const levels = ['OgVli', 'HX2H7', 'wEsLMd', 'Oaajhc', 'I8fSpb'];
      for (const tile of allMatches(['[data-participant-id]'])) {
        if (!rendered(tile)) continue;
        const explicit = tile.getAttribute('data-speaking') === 'true' || tile.getAttribute('data-active-speaker') === 'true';
        const meters = [...tile.querySelectorAll('[jsname="QgSmzd"].DYfzY, [jsname="QgSmzd"].IisKdb')];
        const audible = meters.some(meter => !meter.classList.contains('gjg47c') &&
          levels.some(level => meter.classList.contains(level)) && rendered(meter));
        if (!explicit && !audible) continue;
        const id = tile.getAttribute('data-participant-id');
        const raw = tile.getAttribute('aria-label') || visibleText(tile.querySelector('[data-self-name], span.notranslate:not([aria-hidden="true"])'));
        const name = meet.cleanRosterName(raw.replace(/\s*[,·]\s*(is\s+)?(speaking|presenting|muted|unmuted|đang nói|đang phát biểu).*$/i, ''));
        if (id && name) participants.set(id, {id, name});
      }
      return [...participants.values()];
    },
    sampleActiveSpeaker() {
      const active = meet.activeParticipants();
      if (active.length) return active.length === 1 ? active[0].name : '';
      // Tile đang nói của Meet có chỉ báo âm lượng/border — thử nhiều dấu hiệu.
      const speaking = allMatches([
        "[data-participant-id][data-speaking='true']",
        "[data-active-speaker='true']",
      ]);
      if (speaking.length > 0) {
        const label = speaking[0].getAttribute("aria-label") || "";
        const direct = meet.cleanRosterName(label.replace(/\s*[,·]\s*(presenting|annotating|muted|unmuted|đang trình bày).*$/i, ""));
        if (direct) return direct;
        let el = speaking[0];
        for (let depth = 0; el && depth < 4; depth++, el = el.parentElement) {
          const name = meet.firstNameIn(el);
          if (name) return name;
        }
      }
      // Fallback cho UI Meet hiện hành: trạng thái nói đôi khi chỉ nằm trong
      // aria-label của tile và không có data-speaking/data-active-speaker.
      const labelled = allMatches([
        '[aria-label*="speaking" i]', '[aria-label*="đang nói" i]',
        '[aria-label*="đang phát biểu" i]',
      ]);
      for (const el of labelled) {
        const raw = el.getAttribute("aria-label") || "";
        const name = meet.cleanRosterName(raw.replace(/\s*[,·]\s*(is\s+)?speaking.*$/i, "").replace(/\s*[,·]\s*đang\s+(nói|phát biểu).*$/i, ""));
        if (name) return name;
        const nearby = meet.firstNameIn(el.parentElement);
        if (nearby) return nearby;
      }
      return "";
    },
    microphoneMuted() {
      // Labels trên toolbar mô tả hành động tiếp theo: "Turn on/Bật mic" nghĩa
      // là mic hiện đang tắt; "Turn off/Tắt mic" nghĩa là mic đang bật.
      const controls = allMatches(['button[aria-label], [role="button"][aria-label]']);
      for (const control of controls) {
        const label = String(control.getAttribute("aria-label") || "").toLowerCase();
        if (/turn on (the )?microphone|unmute microphone|bật (mic|micro)(rô)?|bật tiếng/.test(label)) return true;
        if (/turn off (the )?microphone|mute microphone|tắt (mic|micro)(rô)?|tắt tiếng/.test(label)) return false;
      }
      return null;
    },
    // Chẩn đoán DOM: báo từng selector trúng/trượt + snippet thực tế để viết
    // selector khớp 100% thay vì đoán. Không thu nội dung nhạy cảm (cắt 300 ký tự).
    describe() {
      const out = {
        url: (typeof location !== "undefined" && location.href) || "",
        title: (typeof document !== "undefined" && document.title) || "",
        rosterNames: [],
        checks: [],
      };
      const snip = (el) => {
        if (!el || !el.outerHTML) return "";
        return el.outerHTML.slice(0, 300);
      };
      const probe = (label, fn) => {
        try {
          out.checks.push(Object.assign({ label }, fn()));
        } catch (e) {
          out.checks.push({ label, error: String((e && e.message) || e) });
        }
      };
      probe("tiles[data-participant-id]", () => {
        const els = allMatches(["[data-participant-id]"]);
        return { count: els.length, sample: snip(els[0]) };
      });
      probe("roster:scrapeRoster", () => {
        const names = meet.scrapeRoster() || [];
        out.rosterNames = names.map((r) => r.name);
        return { count: names.length };
      });
      probe("speaker:active", () => {
        const value = meet.sampleActiveSpeaker();
        const indicators = allMatches([
          "[data-participant-id][data-speaking='true']", "[data-active-speaker='true']",
          '[aria-label*="speaking" i]', '[aria-label*="đang nói" i]', '[aria-label*="đang phát biểu" i]',
        ]);
        return { name: value || "", indicatorCount: indicators.length, sample: snip(indicators[0]) };
      });
      probe("microphone:meet-state", () => ({ muted: meet.microphoneMuted() }));
      probe("roster:people-panel", () => {
        const panels = allMatches([
          '[aria-label*="People" i]',
          '[aria-label*="Mọi người" i]',
          '[data-panel-id*="people" i]',
          '[data-tab-id*="people" i]',
        ]);
        return { count: panels.length, sample: snip(panels[0]) };
      });
      probe("chat:root", () => {
        const root = meet.chatRoot();
        return { matched: !!root, sample: root ? root.tagName + "#" + (root.id || "") + "." + (root.className || "").toString().slice(0, 80) : "" };
      });
      probe("chat:listitems", () => {
        const root = meet.chatRoot();
        if (!root) return { count: 0 };
        const items = root.querySelectorAll('[role="listitem"], li, [data-message-id]');
        const last = items[items.length - 1];
        return { count: items.length, sample: snip(last) };
      });
      probe("chat:anchor-chain", () => {
        // Root không thấy mà panel đang mở: leo từ ô "Send a message" lên 5 tầng
        // (chỉ tag#id.class, không HTML đầy) để viết selector tới đúng node tin nhắn.
        const anchor = meet.findChatAnchor();
        if (!anchor) return { found: false };
        const chain = [];
        let el = anchor;
        for (let i = 0; i < 6 && el && el.tagName; i++) {
          chain.push(
            el.tagName +
              (el.id ? "#" + el.id : "") +
              (el.className && typeof el.className === "string"
                ? "." + el.className.trim().split(/\s+/).slice(0, 4).join(".")
                : "")
          );
          el = el.parentElement;
        }
        return { found: true, chain: chain.join(" < ") };
      });
      probe("caption:root", () => {
        const root = meet.captionRoot();
        return { matched: !!root, sample: root ? root.tagName + "#" + (root.id || "") + "." + (root.className || "").toString().slice(0, 80) : "" };
      });
      probe("caption:text", () => {
        const root = meet.captionRoot();
        const text = root ? visibleText(root).slice(0, 200) : "";
        return { length: text.length, sample: text };
      });
      probe("chat:blocks", () => {
        const root = meet.chatRoot();
        if (!root) return { count: 0 };
        const blocks = meet.findChatBlocks(root);
        const first = blocks[0];
        return {
          count: blocks.length,
          sample: first ? first.tagName + " len=" + visibleText(first).length : "",
        };
      });
      return out;
    },
  };

  global.ClassNotingPlatforms = { meet };
})(typeof globalThis !== "undefined" ? globalThis : this);
