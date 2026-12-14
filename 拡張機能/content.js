(() => {
  "use strict";

  const HOST_ID = "vrc-youtube-enhancer-host";
  const NATIVE_MESSAGE_TYPE = "VRC_YT_NATIVE";
  const NATIVE_ACTION = "generate";
  const LEGACY_SAVED_LINKS_KEY = "vrcGeneratedLinks";

  let host = null;
  let ui = null;
  let placementScheduled = false;
  let activeVideoUrl = "";
  let expiryTimer = null;
  let savedLinksTimer = null;
  let generationState = {
    busy: false,
    resultUrl: "",
    expirySeconds: null,
    status: "",
    detail: "",
    kind: "info",
    videoUrl: ""
  };

  const versionState = {
    busy: false,
    checking: false,
    ytInstalled: "",
    ytLatest: "",
    ytUpdateAvailable: null,
    denoInstalled: "",
    denoLatest: "",
    denoUpdateAvailable: null,
    stale: false,
    checked: false,
    setupRunning: false,
    message: "導入状況と最新版を自動確認します...",
    messageKind: "info"
  };

  function currentVideoUrl() {
    try {
      const current = new URL(location.href);
      if (!(["youtube.com", "www.youtube.com", "m.youtube.com"].includes(current.hostname))) return "";
      const shortsMatch = current.pathname.match(/^\/shorts\/([A-Za-z0-9_-]+)/);
      if (shortsMatch) return `https://www.youtube.com/watch?v=${encodeURIComponent(shortsMatch[1])}`;
      if (current.pathname !== "/watch" || !current.searchParams.get("v")) return "";
      current.searchParams.delete("list");
      current.searchParams.delete("index");
      current.searchParams.delete("t");
      return current.href;
    } catch (_) {
      return "";
    }
  }

  function copyText(text) {
    return new Promise(async (resolve) => {
      try {
        await navigator.clipboard.writeText(text);
        resolve(true);
        return;
      } catch (_) {
        // Clipboard API can be unavailable in a content-script context; use the legacy fallback.
      }
      const field = document.createElement("textarea");
      field.value = text;
      field.setAttribute("readonly", "");
      field.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;";
      (document.body || document.documentElement).appendChild(field);
      field.focus();
      field.select();
      let copied = false;
      try { copied = document.execCommand("copy"); } catch (_) { copied = false; }
      field.remove();
      resolve(copied);
    });
  }

  function setStatus(status, kind = "info", detail = "") {
    generationState.status = status;
    generationState.kind = kind;
    generationState.detail = detail;
    renderState();
  }

  function renderState() {
    if (!ui) return;
    ui.videoUrl.value = generationState.videoUrl || currentVideoUrl();
    ui.resultUrl.value = generationState.resultUrl;
    renderExpiryInfo();
    ui.status.textContent = generationState.status;
    ui.status.dataset.kind = generationState.kind;
    ui.detail.textContent = generationState.detail;
    ui.copyButton.hidden = !generationState.resultUrl;
    ui.resultUrl.placeholder = generationState.busy ? "生成中です..." : "生成されたリンクがここに表示されます";
    ui.regenerateButton.disabled = generationState.busy;
    ui.triggerButton.setAttribute("aria-busy", generationState.busy ? "true" : "false");
    ui.triggerButton.classList.toggle("is-busy", generationState.busy);
    ui.panel.dataset.state = generationState.busy ? "busy" : generationState.kind;
  }

  function getExpirySeconds(directUrl) {
    try {
      const value = new URL(directUrl).searchParams.get("expire");
      if (!value || !/^\d+$/.test(value)) return null;
      const seconds = Number(value);
      const milliseconds = seconds * 1000;
      return Number.isSafeInteger(seconds) && seconds > 0 && Number.isSafeInteger(milliseconds) && Number.isFinite(new Date(milliseconds).getTime())
        ? seconds
        : null;
    } catch (_) {
      return null;
    }
  }

  function renderExpiryInfo() {
    if (!ui) return;
    const panel = ui.expiryInfo;
    if (!generationState.resultUrl) {
      panel.textContent = "";
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    const seconds = generationState.expirySeconds;
    if (!seconds) {
      panel.textContent = "有効期限を取得できませんでした";
      return;
    }

    const deadline = seconds * 1000;
    const parts = new Intl.DateTimeFormat("ja-JP-u-ca-gregory", {
      timeZone: "Asia/Tokyo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    }).formatToParts(new Date(deadline));
    const datePart = (type) => parts.find((part) => part.type === type)?.value || "";
    const remainingSeconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    let remaining;
    if (remainingSeconds === 0) {
      remaining = "期限切れ";
    } else if (remainingSeconds < 60) {
      remaining = "1分未満";
    } else {
      const totalMinutes = Math.ceil(remainingSeconds / 60);
      const hours = Math.floor(totalMinutes / 60);
      const minutes = totalMinutes % 60;
      remaining = hours > 0 ? `${hours}時間${minutes > 0 ? `${minutes}分` : ""}` : `${minutes}分`;
    }
    panel.textContent = [
      `有効期限：${datePart("year")}/${datePart("month")}/${datePart("day")} ${datePart("hour")}:${datePart("minute")}（JST）`,
      `（${remainingSeconds > 0 ? "約" : ""}${remaining}有効）`,
      "YouTube側の仕様により、表示時刻より早く再生できなくなる場合があります。"
    ].join("\n");
  }

  function startExpiryTimer() {
    if (expiryTimer !== null) clearInterval(expiryTimer);
    expiryTimer = null;
    if (generationState.expirySeconds && generationState.expirySeconds * 1000 > Date.now()) {
      expiryTimer = setInterval(() => {
        renderExpiryInfo();
        if (generationState.expirySeconds * 1000 <= Date.now()) {
          clearInterval(expiryTimer);
          expiryTimer = null;
        }
      }, 30_000);
    }
  }

  function setPanelOpen(open) {
    if (!ui) return;
    if (open) {
      setSavedLinksPanelOpen(false);
      setVersionPanelOpen(false);
    }
    ui.panel.hidden = !open;
    ui.triggerButton.setAttribute("aria-expanded", open ? "true" : "false");
    ui.host.classList.toggle("panel-open", open);
  }

  function setVersionPanelOpen(open) {
    if (!ui) return;
    if (open) {
      setPanelOpen(false);
      setSavedLinksPanelOpen(false);
    }
    ui.versionPanel.hidden = !open;
    ui.versionTriggerButton.setAttribute("aria-expanded", open ? "true" : "false");
    ui.host.classList.toggle("version-panel-open", open);
  }

  function setSavedLinksPanelOpen(open) {
    if (!ui) return;
    if (open) {
      setPanelOpen(false);
      setVersionPanelOpen(false);
    }
    ui.savedLinksPanel.hidden = !open;
    ui.savedLinksTriggerButton.setAttribute("aria-expanded", open ? "true" : "false");
    ui.host.classList.toggle("saved-links-panel-open", open);
    if (open) refreshSavedLinks();
  }

  async function migrateLegacySavedLinks() {
    if (!globalThis.chrome?.storage?.local) return;
    const legacy = await new Promise((resolve) => {
      chrome.storage.local.get(LEGACY_SAVED_LINKS_KEY, (data) => {
        resolve(Array.isArray(data?.[LEGACY_SAVED_LINKS_KEY]) ? data[LEGACY_SAVED_LINKS_KEY] : []);
      });
    });
    if (legacy.length === 0) return;
    const result = await sendNativeRequest({ action: "import_generated_links", generatedLinks: legacy });
    if (result.ok) {
      await new Promise((resolve) => chrome.storage.local.remove(LEGACY_SAVED_LINKS_KEY, resolve));
    }
  }

  function formatSavedLinkExpiry(timestamp) {
    if (!Number.isFinite(timestamp) || timestamp <= 0 || !Number.isFinite(new Date(timestamp).getTime())) {
      return "有効期限：取得できません\n残り時間：取得できません";
    }
    const date = new Intl.DateTimeFormat("ja-JP-u-ca-gregory", {
      timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    }).format(new Date(timestamp));
    const remainingSeconds = Math.max(0, Math.ceil((timestamp - Date.now()) / 1000));
    const remainingMinutes = Math.ceil(remainingSeconds / 60);
    const hours = Math.floor(remainingMinutes / 60);
    const minutes = remainingMinutes % 60;
    const remaining = remainingSeconds === 0 ? "期限切れ"
      : remainingSeconds < 60 ? "1分未満"
        : hours > 0 ? `${hours}時間${minutes > 0 ? `${minutes}分` : ""}` : `${minutes}分`;
    return `有効期限：${date}（JST）\n残り時間：${remainingSeconds > 0 ? "約" : ""}${remaining}`;
  }

  async function refreshSavedLinks() {
    if (!ui) return;
    const result = await sendNativeRequest({ action: "list_generated_links" });
    if (!ui) return;
    ui.savedLinksList.replaceChildren();
    if (!result.ok) {
      const error = document.createElement("div");
      error.className = "saved-links-empty";
      error.textContent = result.error || "保存したリンクを読み込めませんでした";
      ui.savedLinksList.append(error);
      return;
    }
    const saved = Array.isArray(result.generatedLinks) ? result.generatedLinks : [];
    if (saved.length === 0) {
      const empty = document.createElement("div");
      empty.className = "saved-links-empty";
      empty.textContent = "有効な生成リンクはありません";
      ui.savedLinksList.append(empty);
      return;
    }

    for (const item of saved) {
      const card = document.createElement("article");
      card.className = "saved-link-item";
      const title = document.createElement("div");
      title.className = "saved-link-title";
      title.textContent = item.title || item.videoUrl || "YouTube動画";
      const video = document.createElement("a");
      video.className = "saved-link-video";
      video.href = item.videoUrl;
      video.target = "_blank";
      video.rel = "noopener noreferrer";
      video.textContent = item.videoUrl;
      const expiry = document.createElement("div");
      expiry.className = "saved-link-expiry";
      expiry.textContent = formatSavedLinkExpiry(item.expiresAtMs);
      const link = document.createElement("textarea");
      link.className = "saved-link-url";
      link.readOnly = true;
      link.rows = 2;
      link.value = item.directUrl;
      const copy = document.createElement("button");
      copy.type = "button";
      copy.className = "action saved-link-copy";
      copy.textContent = "リンクをコピー";
      copy.addEventListener("click", async () => {
        const copied = await copyText(item.directUrl);
        copy.textContent = copied ? "コピーしました" : "リンク欄を選択してコピー";
        if (!copied) { link.focus(); link.select(); }
        setTimeout(() => { copy.textContent = "リンクをコピー"; }, 1800);
      });
      card.append(title, video, expiry, link, copy);
      ui.savedLinksList.append(card);
    }
  }

  function createUI() {
    const oldHost = document.getElementById(HOST_ID);
    if (oldHost) oldHost.remove();

    const newHost = document.createElement("div");
    newHost.id = HOST_ID;
    newHost.style.cssText = "display:block;width:100%;max-width:100%;position:relative;z-index:20;isolation:isolate;";

    const shadow = newHost.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; display:block; width:100%; font-family:Roboto,Arial,sans-serif; }
      *, *::before, *::after { box-sizing:border-box; }
      .root { width:100%; color:#f1f3f4; font-family:Roboto,Arial,sans-serif; }
      .root.shorts-mode { position:relative; width:48px; }
      .root.shorts-mode .brand,.root.shorts-mode .divider,.root.shorts-mode .saved-links-trigger,.root.shorts-mode .version-trigger,.root.shorts-mode .hint { display:none !important; }
      .root.shorts-mode .enhancer-bar { width:48px; min-height:48px; height:48px; padding:0; justify-content:center; }
      .root.shorts-mode .trigger { width:42px; min-height:42px; height:42px; padding:0; border-radius:50%; }
      .root.shorts-mode .trigger span { display:none; }
      .root.shorts-mode .panel { position:fixed; z-index:2147483647; top:50%; right:84px; transform:translateY(-50%); width:min(390px,calc(100vw - 100px)); max-height:84vh; overflow:auto; margin:0; }
      .enhancer-bar {
        min-height:48px; width:100%; display:flex; align-items:center; justify-content:flex-end; gap:12px;
        padding:5px 12px; border-radius:8px; background:transparent; border:0; box-shadow:none;
      }
      .brand { display:flex; align-items:center; gap:8px; min-width:0; color:#dce5f1; font-size:12px; font-weight:700; letter-spacing:.02em; }
      .brand-mark { width:25px; height:25px; flex:0 0 25px; display:grid; place-items:center; border-radius:7px; background:#344d70; color:#dbeafe; }
      .brand-mark svg { width:16px; height:16px; }
      .divider { height:24px; width:1px; background:rgba(255,255,255,.13); }
      .trigger {
        appearance:none; border:0; min-height:36px; padding:0 12px; border-radius:7px;
        display:inline-flex; align-items:center; justify-content:center; gap:8px;
        background:rgba(32,42,55,.42); color:#eaf1fb; cursor:pointer;
        font:600 13px/1 Roboto,Arial,sans-serif; white-space:nowrap;
        transition:background .14s ease,color .14s ease;
      }
      .trigger:hover,.trigger:focus-visible { background:rgba(52,70,91,.68); outline:none; }
      .trigger[aria-expanded="true"] { background:rgba(59,94,137,.72); color:#fff; }
      .trigger svg { width:17px; height:17px; flex:0 0 17px; }
      /* Restore the labeled version button from the reference toolbar UI. */
      .version-trigger {
        appearance:none; border:1px solid rgba(120,147,178,.28); min-height:36px; padding:0 12px;
        border-radius:7px; display:inline-flex; align-items:center; justify-content:center; gap:8px;
        background:rgba(41,57,77,.48); color:#eaf1fb; cursor:pointer;
        font:600 13px/1 Roboto,Arial,sans-serif; white-space:nowrap;
        transition:background .14s ease,color .14s ease,border-color .14s ease;
      }
      .version-trigger:hover,.version-trigger:focus-visible { background:rgba(52,70,91,.68); border-color:rgba(151,180,214,.48); outline:none; }
      .version-trigger[aria-expanded="true"] { background:rgba(59,94,137,.72); border-color:#5c83b4; color:#fff; }
      .version-trigger svg { width:16px; height:16px; flex:0 0 16px; }
      .version-trigger.has-update-notice { position:relative; }
      .version-trigger.has-update-notice::after {
        content:"!"; position:absolute; top:-7px; right:-6px; display:grid; place-items:center;
        width:17px; height:17px; border:1px solid #fff0b8; border-radius:50%;
        background:#ffd84d; color:#382900; font:800 12px/1 Roboto,Arial,sans-serif;
        box-shadow:0 2px 6px rgba(0,0,0,.5);
      }
      .saved-links-trigger { appearance:none; border:1px solid rgba(120,147,178,.28); min-height:36px; padding:0 12px; border-radius:7px; display:inline-flex; align-items:center; justify-content:center; gap:8px; background:rgba(41,57,77,.48); color:#eaf1fb; cursor:pointer; font:600 13px/1 Roboto,Arial,sans-serif; white-space:nowrap; transition:background .14s ease,color .14s ease,border-color .14s ease; }
      .saved-links-trigger:hover,.saved-links-trigger:focus-visible { background:rgba(52,70,91,.68); border-color:rgba(151,180,214,.48); outline:none; }
      .saved-links-trigger[aria-expanded="true"] { background:rgba(59,94,137,.72); border-color:#5c83b4; color:#fff; }
      .hint { margin-left:0; color:#aebdce; font-size:11px; white-space:nowrap; }
      .panel {
        width:min(100%,560px); margin:8px 0 10px auto; padding:14px;
        border:1px solid #3d526c; border-radius:9px; background:#202d3d;
        color:#eef4fc; box-shadow:0 8px 24px rgba(0,0,0,.28);
      }
      .panel[hidden] { display:none !important; }
      .panel-head { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:12px; }
      .panel-title { color:#f3f7fc; font-size:14px; font-weight:700; }
      .close {
        appearance:none; border:0; border-radius:6px; width:28px; height:28px;
        background:transparent; color:#bac9d9; cursor:pointer; font:20px/1 Arial,sans-serif;
      }
      .close:hover { background:rgba(255,255,255,.1); color:white; }
      .field { margin:0 0 11px; }
      .field label { display:block; margin:0 0 5px; color:#c4d1df; font-size:11px; font-weight:700; }
      .field input,.field textarea {
        width:100%; min-width:0; border:1px solid #43566d; border-radius:6px;
        padding:9px 10px; background:#111c2a; color:#e8f0fa;
        font:12px/1.45 Consolas,"Yu Gothic UI",monospace; outline:none;
      }
      .field input:focus,.field textarea:focus { border-color:#77a9e4; box-shadow:0 0 0 2px rgba(89,151,220,.18); }
      .field input { height:35px; }
      .field textarea { min-height:66px; max-height:130px; resize:vertical; overflow-wrap:anywhere; }
      .field input::placeholder,.field textarea::placeholder { color:#7e91a7; }
      .expiry-info { margin:0 0 4px; color:#c5d1df; font-size:11px; line-height:1.5; white-space:pre-line; overflow-wrap:anywhere; }
      .expiry-info[hidden] { display:none !important; }
      .status { min-height:20px; margin:2px 0 4px; color:#e0e8f2; font-size:13px; font-weight:700; line-height:1.5; white-space:pre-wrap; overflow-wrap:anywhere; }
      .status[data-kind="success"] { color:#8fe1b8; }
      .status[data-kind="error"] { color:#ffaaaa; }
      .detail { min-height:16px; color:#aebdd0; font-size:11px; line-height:1.5; white-space:pre-wrap; overflow-wrap:anywhere; }
      .actions { display:flex; flex-wrap:wrap; gap:8px; justify-content:flex-end; margin-top:12px; }
      .action {
        appearance:none; min-height:34px; border:1px solid #536981; border-radius:6px;
        padding:0 12px; background:#2b4058; color:#eff6ff; cursor:pointer;
        font:600 12px/1 Roboto,Arial,sans-serif;
      }
      .action:hover:not(:disabled) { background:#385574; }
      .action.primary { border-color:#5288c5; background:#356ba5; color:white; }
      .action.primary:hover:not(:disabled) { background:#427fbd; }
      .action:disabled { opacity:.48; cursor:default; }
      .footnote { margin-top:11px; padding-top:9px; border-top:1px solid rgba(255,255,255,.1); color:#91a3b8; font-size:10px; line-height:1.5; }
      .version-intro { margin:-3px 0 12px; color:#ffe0a0; font-size:11px; line-height:1.6; white-space:pre-line; }
      .version-item { padding:11px; margin:0 0 9px; border:1px solid rgba(255,255,255,.09); border-radius:7px; background:#182535; }
      .version-item-head { display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:9px; }
      .version-name { color:#f3f7fc; font-size:12px; font-weight:700; }
      .version-badge { padding:3px 7px; border-radius:999px; color:#aebbd0; background:#303b50; font-size:10px; white-space:nowrap; }
      .version-badge.good { color:#9be6c9; background:#1d3b34; }
      .version-badge.warn { color:#ffe0a0; background:#59451f; }
      .version-badge.bad { color:#ffb7b7; background:#512d39; }
      .version-grid { display:grid; grid-template-columns:1fr 1fr; gap:7px; margin-bottom:9px; }
      .version-item-actions { display:flex; gap:8px; }
      .version-item-actions .version-check,.version-item-actions .version-update { width:auto; flex:1; }
      .version-item-actions .version-check { min-height:31px; font-size:11px; }
      .version-update[hidden] { display:none !important; }
      .version-cell { min-width:0; padding:7px 8px; border-radius:6px; background:#101c2a; }
      .version-cell-label { display:block; margin-bottom:4px; color:#91a3b8; font-size:10px; }
      .version-cell-value { display:block; color:#e5edf7; font-size:11px; overflow-wrap:anywhere; }
      .version-update { width:100%; min-height:31px; border:1px solid #536981; border-radius:6px; padding:0 10px; background:#2b4058; color:#eff6ff; cursor:pointer; font:600 11px/1 Roboto,Arial,sans-serif; }
      .version-update:hover:not(:disabled) { background:#385574; }
      .version-update:disabled { opacity:.55; cursor:default; }
      .version-update.available { border-color:#ffe19a; background:#f0b429; color:#2b2108; }
      .version-update.latest { border-color:#356f5c; background:#1d3b34; color:#9be6c9; }
      .version-update.checking { border-color:#485471; background:#303b50; color:#d9d2ff; }
      .version-check { width:100%; min-height:35px; border:1px solid #5288c5; border-radius:6px; padding:0 12px; background:#356ba5; color:#fff; cursor:pointer; font:600 12px/1 Roboto,Arial,sans-serif; }
      .version-check:hover:not(:disabled) { background:#427fbd; }
      .version-check:disabled { opacity:.55; cursor:default; }
      .first-setup { width:100%; min-height:39px; margin:0 0 9px; border:1px solid #ffe19a; border-radius:7px; padding:0 12px; background:linear-gradient(100deg,#f6ca62,#f0ad22); color:#2b2108; cursor:pointer; font:700 12px/1 Roboto,Arial,sans-serif; box-shadow:0 4px 12px rgba(240,180,41,.14); }
      .first-setup:hover:not(:disabled) { filter:brightness(1.06); }
      .first-setup:disabled { opacity:.58; cursor:default; }
      .first-setup[hidden] { display:none !important; }
      .first-setup.running { border-color:#5288c5; background:#356ba5; color:#fff; }
      .version-message { margin-top:9px; color:#aebdd0; font-size:11px; line-height:1.5; white-space:pre-wrap; overflow-wrap:anywhere; }
      .version-message.success { color:#8fe1b8; }
      .version-message.error { color:#ffaaaa; }
      .saved-links-list { max-height:400px; overflow:auto; }
      .saved-links-empty { padding:16px 8px; color:#aebdd0; text-align:center; font-size:12px; }
      .saved-link-item { min-width:0; padding:10px; margin:0 0 8px; border:1px solid rgba(255,255,255,.1); border-radius:7px; background:rgba(16,28,42,.78); }
      .saved-link-title { margin-bottom:5px; color:#f3f7fc; font-size:12px; font-weight:700; overflow-wrap:anywhere; }
      .saved-link-video { display:block; margin-bottom:6px; color:#9fc8f4; font-size:10px; overflow-wrap:anywhere; }
      .saved-link-expiry { margin-bottom:7px; color:#c5d1df; font-size:10px; }
      .saved-link-url { width:100%; min-height:52px; resize:vertical; border:1px solid #43566d; border-radius:6px; padding:8px; background:rgba(17,28,42,.86); color:#e8f0fa; font:11px/1.45 Consolas,"Yu Gothic UI",monospace; overflow-wrap:anywhere; }
      .saved-link-copy { width:100%; margin-top:7px; background:rgba(43,64,88,.58); }
      .saved-link-copy:hover { background:rgba(56,85,116,.72); }
      @media(max-width:560px) { .hint { display:none; } .enhancer-bar { padding-inline:8px; gap:6px; } .panel { padding:11px; } .version-trigger,.saved-links-trigger { padding-inline:8px; font-size:11px; } .trigger { padding-inline:8px; font-size:11px; } }
    `;

    const root = document.createElement("div");
    root.className = "root";

    const bar = document.createElement("div");
    bar.className = "enhancer-bar";
    const brand = document.createElement("div");
    brand.className = "brand";
    const mark = document.createElement("span");
    mark.className = "brand-mark";
    mark.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M10.6 13.4a1 1 0 0 0 1.4 1.4l3.6-3.6a3.4 3.4 0 0 0-4.8-4.8L8.7 8.5a1 1 0 1 0 1.4 1.4l2.1-2.1a1.4 1.4 0 1 1 2 2l-3.6 3.6ZM13.4 10.6a1 1 0 0 0-1.4-1.4l-3.6 3.6a3.4 3.4 0 1 0 4.8 4.8l2.1-2.1a1 1 0 0 0-1.4-1.4l-2.1 2.1a1.4 1.4 0 0 1-2-2l3.6-3.6Z"/></svg>';
    const brandText = document.createElement("span");
    brandText.textContent = "VRCHAT TOOL";
    brand.append(mark, brandText);

    const divider = document.createElement("span");
    divider.className = "divider";

    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "trigger";
    trigger.setAttribute("aria-expanded", "false");
    trigger.setAttribute("aria-controls", "vrc-link-panel");
    trigger.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M10.6 13.4a1 1 0 0 0 1.4 1.4l3.6-3.6a3.4 3.4 0 0 0-4.8-4.8L8.7 8.5a1 1 0 1 0 1.4 1.4l2.1-2.1a1.4 1.4 0 1 1 2 2l-3.6 3.6ZM13.4 10.6a1 1 0 0 0-1.4-1.4l-3.6 3.6a3.4 3.4 0 1 0 4.8 4.8l2.1-2.1a1 1 0 0 0-1.4-1.4l-2.1 2.1a1.4 1.4 0 0 1-2-2l3.6-3.6Z"/></svg><span>VRCリンクを生成</span>';

    const savedLinksTriggerButton = document.createElement("button");
    savedLinksTriggerButton.type = "button";
    savedLinksTriggerButton.className = "saved-links-trigger";
    savedLinksTriggerButton.setAttribute("aria-expanded", "false");
    savedLinksTriggerButton.setAttribute("aria-controls", "vrc-saved-links-panel");
    savedLinksTriggerButton.textContent = "生成したリンク";

    const versionTrigger = document.createElement("button");
    versionTrigger.type = "button";
    versionTrigger.className = "version-trigger";
    versionTrigger.setAttribute("aria-expanded", "false");
    versionTrigger.setAttribute("aria-controls", "vrc-version-panel");
    versionTrigger.setAttribute("aria-label", "ツールのバージョン確認");
    versionTrigger.title = "ツールのバージョン確認";
    versionTrigger.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 4a8 8 0 1 0 7.75 10h-2.1A6 6 0 1 1 16.2 7.8L13 11h7V4l-2.35 2.35A7.96 7.96 0 0 0 12 4Z"/></svg><span>バージョン確認</span>';

    const hint = document.createElement("span");
    hint.className = "hint";
    hint.textContent = "動画プレイヤー用の直リンクを生成";
    // Keep the generator and version-check controls adjacent at the right edge.
    bar.append(brand, divider, savedLinksTriggerButton, trigger, versionTrigger, hint);

    const panel = document.createElement("section");
    panel.className = "panel";
    panel.id = "vrc-link-panel";
    panel.hidden = true;

    const panelHead = document.createElement("div");
    panelHead.className = "panel-head";
    const panelTitle = document.createElement("div");
    panelTitle.className = "panel-title";
    panelTitle.textContent = "VRChat用リンク生成";
    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.className = "close";
    closeButton.setAttribute("aria-label", "閉じる");
    closeButton.textContent = "×";
    panelHead.append(panelTitle, closeButton);

    const videoFieldWrap = document.createElement("div");
    videoFieldWrap.className = "field";
    const videoLabel = document.createElement("label");
    videoLabel.textContent = "YouTube動画URL";
    const videoUrlField = document.createElement("input");
    videoUrlField.type = "text";
    videoUrlField.readOnly = true;
    videoUrlField.spellcheck = false;
    videoFieldWrap.append(videoLabel, videoUrlField);

    const resultFieldWrap = document.createElement("div");
    resultFieldWrap.className = "field";
    const resultLabel = document.createElement("label");
    resultLabel.textContent = "生成されたVRChat用リンク";
    const resultUrlField = document.createElement("textarea");
    resultUrlField.readOnly = true;
    resultUrlField.rows = 2;
    resultUrlField.spellcheck = false;
    resultUrlField.placeholder = "生成されたリンクがここに表示されます";
    resultFieldWrap.append(resultLabel, resultUrlField);

    const expiryInfo = document.createElement("div");
    expiryInfo.className = "expiry-info";
    expiryInfo.setAttribute("role", "status");
    expiryInfo.setAttribute("aria-live", "polite");
    expiryInfo.hidden = true;

    const status = document.createElement("div");
    status.className = "status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    const detail = document.createElement("div");
    detail.className = "detail";

    const actions = document.createElement("div");
    actions.className = "actions";
    const regenerateButton = document.createElement("button");
    regenerateButton.type = "button";
    regenerateButton.className = "action";
    regenerateButton.textContent = "再生成";
    const copyButton = document.createElement("button");
    copyButton.type = "button";
    copyButton.className = "action primary";
    copyButton.textContent = "リンクをコピー";
    copyButton.hidden = true;
    actions.append(regenerateButton, copyButton);

    const footnote = document.createElement("div");
    footnote.className = "footnote";
    footnote.textContent = '生成したリンクをコピーし、VRChatの動画プレイヤー「LIVE(AVPro)」に貼り付けて再生してください。直リンクには有効期限があります';

    panel.append(panelHead, videoFieldWrap, resultFieldWrap, status, expiryInfo, detail, actions, footnote);

    const savedLinksPanel = document.createElement("section");
    savedLinksPanel.className = "panel saved-links-panel";
    savedLinksPanel.id = "vrc-saved-links-panel";
    savedLinksPanel.hidden = true;
    const savedLinksHead = document.createElement("div");
    savedLinksHead.className = "panel-head";
    const savedLinksTitle = document.createElement("div");
    savedLinksTitle.className = "panel-title";
    savedLinksTitle.textContent = "生成したリンク";
    const savedLinksCloseButton = document.createElement("button");
    savedLinksCloseButton.type = "button";
    savedLinksCloseButton.className = "close";
    savedLinksCloseButton.setAttribute("aria-label", "閉じる");
    savedLinksCloseButton.textContent = "×";
    savedLinksHead.append(savedLinksTitle, savedLinksCloseButton);
    const savedLinksList = document.createElement("div");
    savedLinksList.className = "saved-links-list";
    savedLinksPanel.append(savedLinksHead, savedLinksList);

    // Manual tool-version panel. Opening it does not contact the network;
    // only the explicit check button performs a release-feed check.
    const versionPanel = document.createElement("section");
    versionPanel.className = "panel version-panel";
    versionPanel.id = "vrc-version-panel";
    versionPanel.hidden = true;

    const versionHead = document.createElement("div");
    versionHead.className = "panel-head";
    const versionTitle = document.createElement("div");
    versionTitle.className = "panel-title";
    versionTitle.textContent = "ツールのバージョン確認";
    const versionClose = document.createElement("button");
    versionClose.type = "button";
    versionClose.className = "close";
    versionClose.setAttribute("aria-label", "閉じる");
    versionClose.textContent = "×";
    versionHead.append(versionTitle, versionClose);

    const versionIntro = document.createElement("p");
    versionIntro.className = "version-intro";
    versionIntro.textContent = "確認結果は約30分キャッシュされます。各ツールの「更新を確認」から状態を確認し、更新がある場合は隣の「更新する」を押してください。\n未導入のツールは初回セットアップボタンからまとめてインストールできます。";

    function makeVersionItem(name, prefix) {
      const item = document.createElement("div");
      item.className = "version-item";
      const head = document.createElement("div");
      head.className = "version-item-head";
      const title = document.createElement("span");
      title.className = "version-name";
      title.textContent = name;
      const badge = document.createElement("span");
      badge.className = "version-badge";
      badge.textContent = "未確認";
      head.append(title, badge);

      const grid = document.createElement("div");
      grid.className = "version-grid";
      const installedCell = document.createElement("div");
      installedCell.className = "version-cell";
      const installedLabel = document.createElement("span");
      installedLabel.className = "version-cell-label";
      installedLabel.textContent = "インストール済み";
      const installedValue = document.createElement("strong");
      installedValue.className = "version-cell-value";
      installedValue.textContent = "未確認";
      installedCell.append(installedLabel, installedValue);

      const latestCell = document.createElement("div");
      latestCell.className = "version-cell";
      const latestLabel = document.createElement("span");
      latestLabel.className = "version-cell-label";
      latestLabel.textContent = "公式最新版";
      const latestValue = document.createElement("strong");
      latestValue.className = "version-cell-value";
      latestValue.textContent = "未確認";
      latestCell.append(latestLabel, latestValue);
      grid.append(installedCell, latestCell);

      const actions = document.createElement("div");
      actions.className = "version-item-actions";
      const checkButton = document.createElement("button");
      checkButton.type = "button";
      checkButton.className = "version-check";
      checkButton.textContent = "更新を確認";
      const updateButton = document.createElement("button");
      updateButton.type = "button";
      updateButton.className = "version-update";
      updateButton.textContent = "更新する";
      updateButton.disabled = true;
      updateButton.hidden = true;
      actions.append(checkButton, updateButton);
      item.append(head, grid, actions);
      return { item, badge, installedValue, latestValue, checkButton, updateButton };
    }

    const ytVersionUi = makeVersionItem("yt-dlp", "yt");
    const denoVersionUi = makeVersionItem("Deno", "deno");
    const firstSetupButton = document.createElement("button");
    firstSetupButton.type = "button";
    firstSetupButton.className = "first-setup";
    firstSetupButton.textContent = "初回セットアップ（yt-dlp + Deno）";
    firstSetupButton.hidden = true;
    firstSetupButton.disabled = true;

    const checkVersionsButton = document.createElement("button");
    checkVersionsButton.type = "button";
    checkVersionsButton.className = "version-check";
    checkVersionsButton.textContent = "両方の最新版を確認";
    const versionMessage = document.createElement("div");
    versionMessage.className = "version-message";
    versionMessage.setAttribute("role", "status");
    versionMessage.setAttribute("aria-live", "polite");
    versionMessage.textContent = versionState.message;

    versionPanel.append(versionHead, versionIntro, ytVersionUi.item, denoVersionUi.item, firstSetupButton, checkVersionsButton, versionMessage);
    root.append(bar, panel, savedLinksPanel, versionPanel);
    shadow.append(style, root);
    const instance = {
      host: newHost,
      shadow,
      root,
      panel,
      triggerButton: trigger,
      closeButton,
      versionPanel,
      versionTriggerButton: versionTrigger,
      versionCloseButton: versionClose,
      savedLinksPanel,
      savedLinksTriggerButton,
      savedLinksCloseButton,
      savedLinksList,
      checkVersionsButton,
      firstSetupButton,
      versionMessage,
      ytVersionUi,
      denoVersionUi,
      videoUrl: videoUrlField,
      resultUrl: resultUrlField,
      expiryInfo,
      status,
      detail,
      regenerateButton,
      copyButton
    };

    trigger.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (panel.hidden) {
        setVersionPanelOpen(false);
        setPanelOpen(true);
        const videoUrl = currentVideoUrl();
        if (videoUrl && generationState.videoUrl !== videoUrl) resetForVideo(videoUrl);
        if (!generationState.busy && !generationState.resultUrl && generationState.kind !== "error") {
          generateCurrentVideo();
        }
      } else {
        setPanelOpen(false);
      }
    });
    closeButton.addEventListener("click", () => setPanelOpen(false));
    regenerateButton.addEventListener("click", () => generateCurrentVideo(true));
    copyButton.addEventListener("click", async () => {
      if (!generationState.resultUrl) return;
      const ok = await copyText(generationState.resultUrl);
      detail.textContent = ok ? "リンクをクリップボードにコピーしました" : "自動コピーできませんでした。リンク欄を選択してコピーしてください";
      if (!ok) { resultUrlField.focus(); resultUrlField.select(); }
    });

    versionTrigger.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      setVersionPanelOpen(versionPanel.hidden);
    });
    versionClose.addEventListener("click", () => setVersionPanelOpen(false));
    savedLinksTriggerButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      setSavedLinksPanelOpen(savedLinksPanel.hidden);
    });
    savedLinksCloseButton.addEventListener("click", () => setSavedLinksPanelOpen(false));
    checkVersionsButton.addEventListener("click", () => checkToolVersions());
    ytVersionUi.checkButton.addEventListener("click", () => checkToolVersions("yt"));
    denoVersionUi.checkButton.addEventListener("click", () => checkToolVersions("deno"));
    firstSetupButton.addEventListener("click", runFirstSetup);
    ytVersionUi.updateButton.addEventListener("click", () => updateTool("yt"));
    denoVersionUi.updateButton.addEventListener("click", () => updateTool("deno"));

    return instance;
  }

  function sendNativeRequest(payload) {
    return new Promise((resolve) => {
      if (!globalThis.chrome?.runtime?.sendMessage) {
        resolve({ ok: false, error: "拡張機能の通信APIを利用できません。通常のChromeまたはEdgeで実行してください" });
        return;
      }
      try {
        chrome.runtime.sendMessage({ type: NATIVE_MESSAGE_TYPE, payload }, (response) => {
          const lastError = chrome.runtime.lastError;
          if (lastError) {
            resolve({ ok: false, error: `連携プログラムに接続できません。install.batを実行し、ブラウザーを再起動してください\n${lastError.message}` });
          } else {
            resolve(response || { ok: false, error: "連携プログラムから応答がありませんでした" });
          }
        });
      } catch (error) {
        resolve({ ok: false, error: String(error?.message || error) });
      }
    });
  }

  function renderVersionItem(target, values, available, hasVersions, setupNeeded) {
    target.installedValue.textContent = values.installed || "未インストール";
    target.latestValue.textContent = values.latest || "取得できません";
    target.badge.className = "version-badge";
    target.updateButton.className = "version-update";
    target.updateButton.hidden = versionState.checking || available !== true || !values.installed;

    if (versionState.checking) {
      target.badge.textContent = "確認中です...";
      target.updateButton.textContent = "更新する";
      target.updateButton.classList.add("checking");
      target.updateButton.disabled = true;
    } else if (versionState.stale) {
      target.badge.textContent = "再確認が必要";
      target.badge.classList.add("bad");
      target.updateButton.textContent = "更新する";
      target.updateButton.disabled = true;
    } else if (available === true && values.installed) {
      target.badge.textContent = "更新あり";
      target.badge.classList.add("warn");
      target.updateButton.textContent = "更新する";
      target.updateButton.classList.add("available");
      target.updateButton.disabled = versionState.busy;
    } else if (setupNeeded && !values.installed) {
      target.badge.textContent = "未インストール";
      target.badge.classList.add("bad");
      target.updateButton.textContent = "更新する";
      target.updateButton.disabled = true;
    } else if (setupNeeded) {
      target.badge.textContent = "セットアップ対象";
      target.badge.classList.add("warn");
      target.updateButton.textContent = "更新する";
      target.updateButton.disabled = true;
    } else if (available === false && hasVersions) {
      target.badge.textContent = "最新版";
      target.badge.classList.add("good");
      target.updateButton.textContent = "更新する";
      target.updateButton.classList.add("latest");
      target.updateButton.disabled = true;
    } else {
      target.badge.textContent = values.installed ? "未確認" : "未インストール";
      target.badge.classList.add("bad");
      target.updateButton.textContent = "更新する";
      target.updateButton.disabled = true;
    }
  }

  function renderVersionState() {
    if (!ui) return;
    const setupNeeded = versionState.checked && (!versionState.ytInstalled || !versionState.denoInstalled);
    renderVersionItem(
      ui.ytVersionUi,
      { installed: versionState.ytInstalled, latest: versionState.ytLatest },
      versionState.ytUpdateAvailable,
      Boolean(versionState.ytInstalled && versionState.ytLatest),
      setupNeeded
    );
    renderVersionItem(
      ui.denoVersionUi,
      { installed: versionState.denoInstalled, latest: versionState.denoLatest },
      versionState.denoUpdateAvailable,
      Boolean(versionState.denoInstalled && versionState.denoLatest),
      setupNeeded
    );

    ui.firstSetupButton.hidden = !setupNeeded;
    ui.firstSetupButton.disabled = versionState.busy || versionState.stale;
    ui.firstSetupButton.classList.toggle("running", versionState.setupRunning);
    ui.firstSetupButton.textContent = versionState.setupRunning
      ? "初回セットアップ中です..."
      : "初回セットアップ（yt-dlp + Denoをインストール）";

    ui.versionTriggerButton.classList.toggle(
      "has-update-notice",
      !versionState.checking && !versionState.stale &&
        (versionState.ytUpdateAvailable === true || versionState.denoUpdateAvailable === true)
    );
    ui.ytVersionUi.checkButton.disabled = versionState.busy;
    ui.ytVersionUi.checkButton.textContent = versionState.checking ? "確認中です..." : "更新を確認";
    ui.denoVersionUi.checkButton.disabled = versionState.busy;
    ui.denoVersionUi.checkButton.textContent = versionState.checking ? "確認中です..." : "更新を確認";
    ui.checkVersionsButton.disabled = versionState.busy;
    ui.checkVersionsButton.textContent = versionState.checking ? "確認中です..." : "両方の最新版を確認";
    ui.versionMessage.textContent = versionState.message;
    ui.versionMessage.className = `version-message ${versionState.messageKind || ""}`.trim();
  }

  async function checkToolVersions(targetTool = null) {
    if (versionState.busy || !ui) return;
    versionState.busy = true;
    versionState.checking = true;
    versionState.stale = false;
    const checkYt = !targetTool || targetTool === "yt";
    const checkDeno = !targetTool || targetTool === "deno";
    versionState.message = targetTool === "yt"
      ? "yt-dlpの最新版を確認しています..."
      : targetTool === "deno"
        ? "Denoの最新版を確認しています..."
        : "yt-dlpとDenoの最新版を確認しています...";
    versionState.messageKind = "";
    renderVersionState();

    const result = await sendNativeRequest({ action: "check_updates" });
    versionState.busy = false;
    versionState.checking = false;

    if (!result.ok) {
      if (checkYt) versionState.ytUpdateAvailable = null;
      if (checkDeno) versionState.denoUpdateAvailable = null;
      versionState.stale = true;
      versionState.message = result.error || "更新情報を確認できませんでした。時間を空けてから再試行してください";
      versionState.messageKind = "error";
      renderVersionState();
      return;
    }

    versionState.checked = true;
    if (checkYt) {
      versionState.ytInstalled = result.installedVersion || "";
      versionState.ytLatest = result.latestVersion || "";
      versionState.ytUpdateAvailable = typeof result.updateAvailable === "boolean" ? result.updateAvailable : null;
    }
    if (checkDeno) {
      versionState.denoInstalled = result.denoInstalledVersion || "";
      versionState.denoLatest = result.denoLatestVersion || "";
      versionState.denoUpdateAvailable = typeof result.denoUpdateAvailable === "boolean" ? result.denoUpdateAvailable : null;
    }
    versionState.stale = Boolean(result.statusIsStale);
    if (versionState.stale) {
      versionState.message = result.statusMessage || "前回の確認結果を表示しています。最新状態とは限らないため、更新前に再確認してください";
      versionState.messageKind = "error";
      renderVersionState();
      return;
    }

    const updateTargets = [];
    if (checkYt && versionState.ytInstalled && versionState.ytUpdateAvailable === true) updateTargets.push("yt");
    if (checkDeno && versionState.denoInstalled && versionState.denoUpdateAvailable === true) updateTargets.push("deno");

    const checkedTools = checkYt && checkDeno ? null : targetTool === "yt" ? "yt-dlp" : "Deno";
    const setupNeeded = checkedTools === "yt-dlp"
      ? !versionState.ytInstalled
      : checkedTools === "Deno"
        ? !versionState.denoInstalled
        : !versionState.ytInstalled || !versionState.denoInstalled;
    versionState.message = setupNeeded
      ? checkedTools
        ? `${checkedTools}が未導入です。初回セットアップから導入してください`
        : "未導入のツールがあります。初回セットアップボタンからまとめてインストールしてください"
      : updateTargets.length > 0
        ? "更新があります。対象ツールの「更新する」ボタンから個別に更新できます"
        : checkedTools
          ? `${checkedTools}は最新版です`
          : "yt-dlpとDenoは両方とも最新版です";
    versionState.messageKind = setupNeeded || updateTargets.length > 0 ? "" : "success";
    renderVersionState();
  }

  async function runFirstSetup() {
    if (versionState.busy || versionState.stale || !versionState.checked) return;
    const needsSetup = !versionState.ytInstalled || !versionState.denoInstalled;
    if (!needsSetup) return;

    versionState.busy = true;
    versionState.setupRunning = true;
    versionState.message = "初回セットアップを開始します。yt-dlpとDenoを順番に取得・検証します...";
    versionState.messageKind = "";
    renderVersionState();

    const failures = [];

    // Both actions use the release tags from the last manual version check.
    // Calling both is intentional: an already-current tool is verified and
    // left in place, while a missing or outdated tool is installed/updated.
    versionState.message = "初回セットアップ中です。yt-dlpを取得・検証しています...";
    renderVersionState();
    const ytResult = await sendNativeRequest({ action: "update" });
    if (ytResult.ok) {
      versionState.ytInstalled = ytResult.installedVersion || versionState.ytInstalled;
      versionState.ytLatest = ytResult.latestVersion || versionState.ytLatest;
      versionState.ytUpdateAvailable = false;
    } else {
      failures.push(`yt-dlp: ${ytResult.error || "インストールに失敗しました"}`);
    }
    renderVersionState();

    versionState.message = "初回セットアップ中です。Denoを取得し、SHA-256を検証しています...";
    renderVersionState();
    const denoResult = await sendNativeRequest({ action: "update_deno" });
    if (denoResult.ok) {
      versionState.denoInstalled = denoResult.denoInstalledVersion || versionState.denoInstalled;
      versionState.denoLatest = denoResult.denoLatestVersion || versionState.denoLatest;
      versionState.denoUpdateAvailable = false;
    } else {
      failures.push(`Deno: ${denoResult.error || "インストールに失敗しました"}`);
    }

    versionState.busy = false;
    versionState.setupRunning = false;
    versionState.checked = true;

    const bothInstalled = Boolean(versionState.ytInstalled && versionState.denoInstalled);
    if (failures.length === 0 && bothInstalled) {
      versionState.stale = false;
      versionState.message = `初回セットアップが完了しました！\nyt-dlp: ${versionState.ytInstalled}\nDeno: ${versionState.denoInstalled}\n2つのツールを利用できます`;
      versionState.messageKind = "success";
    } else {
      versionState.message = [
        "初回セットアップを完了できませんでした",
        `yt-dlp: ${versionState.ytInstalled || "未インストール"}`,
        `Deno: ${versionState.denoInstalled || "未インストール"}`,
        ...failures,
        "再試行する前に、通信状態とエラー内容を確認してください"
      ].join("\n");
      versionState.messageKind = "error";
    }
    renderVersionState();
  }

  async function updateTool(tool) {
    if (versionState.busy || versionState.stale) return;
    const available = tool === "yt" ? versionState.ytUpdateAvailable : versionState.denoUpdateAvailable;
    if (available !== true) return;

    versionState.busy = true;
    versionState.message = tool === "yt"
      ? "公式配布元からyt-dlpを取得・検証しています..."
      : "公式配布元からDenoを取得し、SHA-256とバージョンを検証しています...";
    versionState.messageKind = "";
    renderVersionState();

    const result = await sendNativeRequest({ action: tool === "yt" ? "update" : "update_deno" });
    versionState.busy = false;
    if (!result.ok) {
      versionState.message = result.error || (tool === "yt" ? "yt-dlpの更新に失敗しました" : "Denoの更新に失敗しました");
      versionState.messageKind = "error";
      renderVersionState();
      return;
    }

    if (tool === "yt") {
      versionState.ytInstalled = result.installedVersion || versionState.ytInstalled;
      versionState.ytLatest = result.latestVersion || versionState.ytLatest;
      versionState.ytUpdateAvailable = typeof result.updateAvailable === "boolean" ? result.updateAvailable : false;
    } else {
      versionState.denoInstalled = result.denoInstalledVersion || versionState.denoInstalled;
      versionState.denoLatest = result.denoLatestVersion || versionState.denoLatest;
      versionState.denoUpdateAvailable = typeof result.denoUpdateAvailable === "boolean" ? result.denoUpdateAvailable : false;
    }
    versionState.stale = false;
    versionState.checked = true;
    versionState.message = tool === "yt"
      ? `yt-dlp ${versionState.ytInstalled} を利用できます`
      : `Deno ${versionState.denoInstalled} を利用できます`;
    versionState.messageKind = "success";
    renderVersionState();
  }

  function resetForVideo(url) {
    if (expiryTimer !== null) clearInterval(expiryTimer);
    expiryTimer = null;
    generationState = {
      busy: false,
      resultUrl: "",
      expirySeconds: null,
      status: "ボタンを押すとVRChat用リンクを生成します",
      detail: "",
      kind: "info",
      videoUrl: url
    };
    renderState();
  }

  async function generateCurrentVideo(force = false) {
    const videoUrl = currentVideoUrl();
    if (!videoUrl) {
      setStatus("YouTube動画を確認できません", "error", "通常のYouTube動画ページを開いてから再度お試しください");
      return;
    }
    if (generationState.busy) return;
    if (!force && generationState.resultUrl && generationState.videoUrl === videoUrl) return;

    generationState.busy = true;
    generationState.videoUrl = videoUrl;
    generationState.resultUrl = "";
    generationState.expirySeconds = null;
    if (expiryTimer !== null) clearInterval(expiryTimer);
    expiryTimer = null;
    setStatus("保存済みリンクを確認しています...", "info", "以前生成した有効なリンクがあれば再利用します");
    renderState();

    if (!globalThis.chrome?.runtime?.sendMessage) {
      generationState.busy = false;
      setStatus("生成に失敗しました", "error", "拡張機能の通信APIを利用できません。通常のChromeまたはEdgeに拡張機能を読み込んでください");
      return;
    }

    try {
      await migrateLegacySavedLinks();
      const title = document.querySelector("ytd-watch-metadata h1 yt-formatted-string, h1 yt-formatted-string")?.textContent?.trim()
        || document.title.replace(/\s*-\s*YouTube\s*$/, "").trim()
        || videoUrl;
      const videoTitle = title.slice(0, 500);
      setStatus("生成中です...", "info", "yt-dlpでVRChat用の動画直リンクを取得しています");
      renderState();
      chrome.runtime.sendMessage({
        type: NATIVE_MESSAGE_TYPE,
        payload: { action: NATIVE_ACTION, url: videoUrl, title: videoTitle, force }
      }, async (response) => {
        const lastError = chrome.runtime.lastError;
        generationState.busy = false;

        if (lastError || !response?.ok || typeof response.directUrl !== "string" || !response.directUrl) {
          setStatus("生成に失敗しました", "error", response?.error || lastError?.message || "連携プログラムから有効なURLが返されませんでした。install.batを実行し、ブラウザーを再起動してください");
          return;
        }

        generationState.resultUrl = response.directUrl;
        generationState.expirySeconds = getExpirySeconds(response.directUrl);
        renderExpiryInfo();
        startExpiryTimer();
        const copied = await copyText(response.directUrl);
        setStatus(
          response.cached ? "保存済みリンクを表示しました" : "生成しました！このリンクを動画プレイヤーの「LIVE(AVPro)」で再生してください",
          "success",
          response.cached
            ? (copied ? "同じ動画のキャッシュ済みリンクを表示し、コピーしました" : "同じ動画のキャッシュ済みリンクを表示しています")
            : (copied ? "生成したリンクをクリップボードに自動コピーしました" : "自動コピーできませんでした。下の「リンクをコピー」からコピーしてください")
        );
      });
    } catch (error) {
      generationState.busy = false;
      setStatus("生成に失敗しました", "error", String(error?.message || error));
    }
  }

  function findPlacementPoint() {
    if (/^\/shorts\//.test(location.pathname)) {
      const actionRail = document.querySelector([
        ".ytReelPlayerOverlayViewModelActionsContainer reel-action-bar-view-model",
        "yt-reel-player-overlay-view-model reel-action-bar-view-model",
        "reel-action-bar-view-model.ytwReelActionBarViewModelHost",
        "ytd-reel-player-overlay-renderer #actions",
        "ytd-reel-video-renderer #actions"
      ].join(","));
      if (actionRail) {
        const likeButton = actionRail.querySelector([
          "ytd-like-button-renderer",
          "button[aria-label*='Like' i]",
          "button[aria-label*='いいね']",
          "[aria-label*='Like' i]",
          "[aria-label*='いいね']"
        ].join(","));
        let before = likeButton;
        while (before?.parentElement && before.parentElement !== actionRail) before = before.parentElement;
        if (before?.parentElement !== actionRail) before = actionRail.firstElementChild;
        while (before?.id === HOST_ID) before = before.nextElementSibling;
        return { parent: actionRail, before: before || null, shorts: true };
      }
      return null;
    }

    // The player wrapper can change its height or crop behavior for videos
    // that are not 16:9. Put the toolbar in YouTube's normal below-player
    // flow so it remains visible for portrait and square videos as well.
    const belowPlayer = document.querySelector("ytd-watch-flexy #below");
    if (belowPlayer) {
      const firstContent = Array.from(belowPlayer.children).find((child) => child.id !== HOST_ID) || null;
      return { parent: belowPlayer, before: firstContent, belowPlayer: true };
    }

    const selectors = [
      "ytd-watch-flexy #player-container-outer",
      "ytd-watch-flexy ytd-player",
      "ytd-watch-flexy #player-container-inner",
      "ytd-watch-flexy #player"
    ];
    for (const selector of selectors) {
      const element = document.querySelector(selector);
      if (element?.parentElement) {
        let before = element.nextSibling;
        while (before?.id === HOST_ID) before = before.nextSibling;
        return { parent: element.parentElement, before };
      }
    }
    return null;
  }

  function placeEnhancerBar() {
    const videoUrl = currentVideoUrl();
    const currentHost = document.getElementById(HOST_ID);
    if (!videoUrl) {
      currentHost?.remove();
      if (savedLinksTimer !== null) clearInterval(savedLinksTimer);
      savedLinksTimer = null;
      host = null;
      ui = null;
      activeVideoUrl = "";
      return;
    }

    if (activeVideoUrl !== videoUrl) {
      activeVideoUrl = videoUrl;
      if (ui) setPanelOpen(false);
      resetForVideo(videoUrl);
    }

    const placement = findPlacementPoint();
    if (!placement?.parent) {
      if (/^\/shorts\//.test(location.pathname)) host?.remove();
      return;
    }

    if (!ui || !ui.host.isConnected) {
      ui = createUI();
      host = ui.host;
      checkToolVersions();
      migrateLegacySavedLinks().then(() => refreshSavedLinks());
      if (savedLinksTimer === null) {
        savedLinksTimer = setInterval(() => refreshSavedLinks(), 15_000);
      }
    }

    const correctPosition = host.parentElement === placement.parent && host.nextSibling === placement.before;
    if (!correctPosition) {
      host.remove();
      placement.parent.insertBefore(host, placement.before);
    }
    host.style.marginBottom = placement.belowPlayer ? "-20px" : "";
    ui.root.classList.toggle("shorts-mode", Boolean(placement.shorts));
    host.classList.toggle("ytwReelActionBarViewModelHostDesktopActionButton", Boolean(placement.shorts));
    ui.videoUrl.value = videoUrl;
    renderVersionState();
  }

  function schedulePlacement() {
    if (placementScheduled) return;
    placementScheduled = true;
    requestAnimationFrame(() => {
      placementScheduled = false;
      try { placeEnhancerBar(); }
      catch (error) { console.error("VRC YouTube Link Generator UI error:", error); }
    });
  }

  schedulePlacement();
  document.addEventListener("yt-navigate-finish", () => setTimeout(schedulePlacement, 250));
  document.addEventListener("yt-page-data-updated", () => setTimeout(schedulePlacement, 250));
  window.addEventListener("popstate", () => setTimeout(schedulePlacement, 250));

  const observer = new MutationObserver(schedulePlacement);
  observer.observe(document.documentElement, { childList: true, subtree: true });

})();
