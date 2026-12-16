(() => {
  "use strict";

  const HOST_ID = "vrc-youtube-enhancer-host";
  const NATIVE_MESSAGE_TYPE = "VRC_YT_NATIVE";
  const NATIVE_ACTION = "generate";
  const LEGACY_SAVED_LINKS_KEY = "vrcGeneratedLinks";
  const HISTORY_ARCHIVE_KEY = "vrcGeneratedLinkArchive";
  const HISTORY_HIDDEN_KEY = "vrcGeneratedLinkHidden";
  const HISTORY_LIMIT_KEY = "vrcGeneratedLinkLimit";
  const HISTORY_LIMITS = [10, 15, 20, 30, 40, 50];

  let host = null;
  let ui = null;
  let placementScheduled = false;
  let activeVideoUrl = "";
  let expiryTimer = null;
  let savedLinksTimer = null;
  let savedLinksRefreshPromise = null;
  let savedLinksCache = null;
  let savedLinksRenderKey = "";
  let savedLinksCategory = "valid";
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
    extensionChecking: false,
    extensionChecked: false,
    extensionUpdateAvailable: null,
    message: "導入状況と最新版を自動確認します...",
    messageKind: "info"
  };

  function currentVideoUrl() {
    try {
      const current = new URL(location.href);
      if (!(["youtube.com", "www.youtube.com", "m.youtube.com"].includes(current.hostname))) return "";
      const shortsMatch = current.pathname.match(/^\/shorts\/([A-Za-z0-9_-]+)/);
      if (shortsMatch) return `https://www.youtube.com/shorts/${encodeURIComponent(shortsMatch[1])}`;
      if (current.pathname !== "/watch" || !current.searchParams.get("v")) return "";
      current.searchParams.delete("list");
      current.searchParams.delete("index");
      current.searchParams.delete("t");
      current.searchParams.delete("start_radio");
      current.searchParams.delete("rv");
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
    ui.resultUrl.value = generationState.resultUrl || "";
    renderExpiryInfo();
    ui.status.textContent = generationState.status;
    ui.status.dataset.kind = generationState.kind;
    ui.detail.textContent = generationState.detail;
    ui.copyButton.hidden = !generationState.resultUrl;
    const expired = Boolean(generationState.expirySeconds && generationState.expirySeconds * 1000 <= Date.now());
    ui.copyButton.textContent = expired ? "削除" : "リンクをコピー";
    ui.copyButton.classList.toggle("danger", expired);
    ui.resultUrl.hidden = !generationState.resultUrl;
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
    const remainingText = remainingSeconds === 0
      ? "有効期限が切れました"
      : `残り時間：約${remaining}`;
    panel.textContent = [
      `有効期限：${datePart("year")}/${datePart("month")}/${datePart("day")} ${datePart("hour")}:${datePart("minute")}（JST）`,
      remainingText,
      "YouTube側の仕様により、表示時刻より早く再生できなくなる場合があります。"
    ].join("\n");
  }

  function startExpiryTimer() {
    if (expiryTimer !== null) clearInterval(expiryTimer);
    expiryTimer = null;
    if (generationState.expirySeconds && generationState.expirySeconds * 1000 > Date.now()) {
      expiryTimer = setInterval(() => {
        renderExpiryInfo();
        renderState();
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
    if (open) {
      startSavedLinksPolling();
      refreshSavedLinks().catch((error) => console.warn("保存済みリンクの読み込みに失敗しました", error));
    } else {
      stopSavedLinksPolling();
    }
  }

  function startSavedLinksPolling() {
    stopSavedLinksPolling();
    savedLinksTimer = setInterval(() => {
      if (ui && !ui.savedLinksPanel.hidden) {
        refreshSavedLinks().catch((error) => console.warn("保存済みリンクの更新に失敗しました", error));
      }
    }, 30_000);
  }

  function stopSavedLinksPolling() {
    if (savedLinksTimer !== null) clearInterval(savedLinksTimer);
    savedLinksTimer = null;
  }

  async function migrateLegacySavedLinks() {
    if (!globalThis.chrome?.storage?.local) return;
    const legacy = await new Promise((resolve) => {
      chrome.storage.local.get(LEGACY_SAVED_LINKS_KEY, (data) => {
        resolve(Array.isArray(data?.[LEGACY_SAVED_LINKS_KEY]) ? data[LEGACY_SAVED_LINKS_KEY] : []);
      });
    });
    if (legacy.length === 0) return;

    // Keep legacy records in extension storage before Native Messaging imports
    // them, because the host only imports unexpired URLs.
    const stored = await new Promise((resolve) => {
      chrome.storage.local.get([HISTORY_ARCHIVE_KEY, HISTORY_HIDDEN_KEY, HISTORY_LIMIT_KEY], resolve);
    });
    const limitValue = Number(stored?.[HISTORY_LIMIT_KEY]);
    const limit = HISTORY_LIMITS.includes(limitValue) ? limitValue : 20;
    const hidden = new Set(Array.isArray(stored?.[HISTORY_HIDDEN_KEY]) ? stored[HISTORY_HIDDEN_KEY] : []);
    const byUrl = new Map();
    for (const item of Array.isArray(stored?.[HISTORY_ARCHIVE_KEY]) ? stored[HISTORY_ARCHIVE_KEY] : []) {
      if (item?.directUrl && !hidden.has(item.directUrl)) byUrl.set(item.directUrl, item);
    }
    for (const raw of legacy) {
      const directUrl = raw?.directUrl || raw?.direct_url || "";
      try { if (new URL(directUrl).protocol !== "https:") continue; } catch (_) { continue; }
      if (hidden.has(directUrl)) continue;
      let expiresAtMs = raw?.expiresAtMs ?? raw?.expires_at_ms ?? null;
      if (expiresAtMs === null || expiresAtMs === undefined || !Number.isFinite(Number(expiresAtMs)) || Number(expiresAtMs) <= 0) {
        const expiry = new URL(directUrl).searchParams.get("expire");
        expiresAtMs = expiry && /^\d+$/.test(expiry) ? Number(expiry) * 1000 : null;
      }
      const videoUrl = raw?.videoUrl || raw?.video_url || "";
      byUrl.set(directUrl, {
        id: raw?.id || directUrl,
        videoUrl,
        title: String(raw?.title || videoUrl || "YouTube動画").slice(0, 500),
        directUrl,
        createdAtMs: Number(raw?.createdAtMs || raw?.created_at_ms || Date.now()),
        expiresAtMs
      });
    }
    const merged = [...byUrl.values()].sort((a, b) => Number(b.createdAtMs || 0) - Number(a.createdAtMs || 0));
    merged.slice(limit).forEach((item) => hidden.add(item.directUrl));
    await new Promise((resolve) => chrome.storage.local.set({
      [HISTORY_ARCHIVE_KEY]: merged.slice(0, limit),
      [HISTORY_HIDDEN_KEY]: [...hidden].slice(-500)
    }, resolve));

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
    const remaining = remainingSeconds < 60 ? "1分未満"
      : hours > 0 ? `${hours}時間${minutes > 0 ? `${minutes}分` : ""}` : `${minutes}分`;
    const remainingText = remainingSeconds === 0
      ? "有効期限が切れました"
      : `残り時間：約${remaining}`;
    return `有効期限：${date}（JST）\n${remainingText}`;
  }

  async function getHistorySettings() {
    if (!globalThis.chrome?.storage?.local) return { archive: [], hidden: [] };
    return await new Promise((resolve) => chrome.storage.local.get([HISTORY_ARCHIVE_KEY, HISTORY_HIDDEN_KEY, HISTORY_LIMIT_KEY], (data) => {
      const storedLimit = Number(data?.[HISTORY_LIMIT_KEY]);
      resolve({
        archive: Array.isArray(data?.[HISTORY_ARCHIVE_KEY]) ? data[HISTORY_ARCHIVE_KEY] : [],
        hidden: Array.isArray(data?.[HISTORY_HIDDEN_KEY]) ? data[HISTORY_HIDDEN_KEY] : [],
        limit: HISTORY_LIMITS.includes(storedLimit) ? storedLimit : 20
      });
    }));
  }

  async function saveHistory(archive, hidden) {
    if (!globalThis.chrome?.storage?.local) return;
    await new Promise((resolve) => chrome.storage.local.set({
      [HISTORY_ARCHIVE_KEY]: archive,
      [HISTORY_HIDDEN_KEY]: hidden.slice(-500)
    }, resolve));
  }

  function getYoutubeVideoId(url) {
    try {
      const parsed = new URL(url);
      if (parsed.hostname === "youtu.be") return parsed.pathname.slice(1).split("/")[0];
      if (["youtube.com", "www.youtube.com", "m.youtube.com"].includes(parsed.hostname)) {
        if (parsed.pathname === "/watch") return parsed.searchParams.get("v") || "";
        const match = parsed.pathname.match(/^\/(?:shorts|embed)\/([A-Za-z0-9_-]+)/);
        return match?.[1] || "";
      }
    } catch (_) {}
    return "";
  }

  function getCurrentVideoTitle(videoUrl) {
    const selectors = [
      "ytd-reel-video-renderer[is-active] #video-title",
      "ytd-reel-video-renderer[is-active] h2",
      "yt-shorts-video-title-view-model h2",
      "yt-shorts-video-title-view-model [role=heading]",
      "ytd-watch-metadata h1 yt-formatted-string",
      "h1 yt-formatted-string"
    ];
    for (const selector of selectors) {
      const value = document.querySelector(selector)?.textContent?.trim();
      if (value && value.length > 1) return value.slice(0, 500);
    }
    const metaTitle = document.querySelector('meta[name="title"]')?.content
      || document.querySelector('meta[property="og:title"]')?.content
      || "";
    if (metaTitle.trim()) return metaTitle.trim().replace(/\s*-\s*YouTube\s*$/, "").slice(0, 500);
    const pageTitle = document.title.replace(/\s*-\s*YouTube\s*$/, "").trim();
    if (pageTitle && pageTitle.toLowerCase() !== "youtube shorts") return pageTitle.slice(0, 500);
    return videoUrl;
  }

  async function removeSavedLinkHistory(directUrl) {
    if (!directUrl) return;
    const nativeResult = await sendNativeRequest({ action: "delete_generated_link", directUrl });
    const current = await getHistorySettings();
    const nextHidden = new Set(current.hidden || []);
    nextHidden.add(directUrl);
    const retained = (current.archive || []).filter((entry) => (entry?.directUrl || entry?.direct_url) !== directUrl);
    await saveHistory(retained, [...nextHidden]);
    await refreshSavedLinks();
    if (!nativeResult?.ok) {
      setStatus("表示上の履歴は削除しましたが、PC側の履歴ファイルは削除できませんでした", "error", nativeResult?.error || "連携プログラムの応答がありません");
    }
  }

  async function refreshSavedLinks() {
    if (!ui || ui.savedLinksPanel.hidden) return;
    if (savedLinksRefreshPromise) return savedLinksRefreshPromise;

    const targetUi = ui;
    const refreshTask = (async () => {
      // Settings storage and Native Messaging can be read in parallel.
      const [settings, result] = await Promise.all([
        getHistorySettings(),
        sendNativeRequest({ action: "list_generated_links" })
      ]);
      if (!ui || ui !== targetUi || ui.savedLinksPanel.hidden) return;

      const nativeEntries = result?.ok && Array.isArray(result.generatedLinks) ? result.generatedLinks : [];
      const nativeExpiredEntries = result?.ok && Array.isArray(result.expiredGeneratedLinks) ? result.expiredGeneratedLinks : [];
      const nativeError = result?.ok ? "" : (result?.error || "連携プログラムから履歴を取得できませんでした");
      savedLinksCache = { settings, nativeEntries, nativeExpiredEntries, nativeError };
      renderSavedLinksFromCache();
    })();

    savedLinksRefreshPromise = refreshTask;
    try {
      return await refreshTask;
    } finally {
      if (savedLinksRefreshPromise === refreshTask) savedLinksRefreshPromise = null;
    }
  }

  function updateSavedLinksExpiryLabels() {
    if (!ui) return;
    ui.savedLinksList.querySelectorAll(".saved-link-expiry[data-expires-at]").forEach((element) => {
      element.textContent = formatSavedLinkExpiry(Number(element.dataset.expiresAt));
    });
  }

  function renderSavedLinksFromCache() {
    if (!ui || ui.savedLinksPanel.hidden || !savedLinksCache) return;
    const { settings, nativeEntries, nativeExpiredEntries, nativeError } = savedLinksCache;
    const archivedEntries = Array.isArray(settings.archive) ? settings.archive : [];

    // TXT files are authoritative. Chrome storage enriches matching entries only.
    const archiveByUrl = new Map(archivedEntries.map((item) => [item?.directUrl || item?.direct_url || "", item]));
    const mergeNativeEntries = (sourceEntries) => {
      const mergedByUrl = new Map();
      for (const rawItem of sourceEntries) {
        const metadata = archiveByUrl.get(rawItem?.directUrl || rawItem?.direct_url || "") || {};
        const item = { ...metadata, ...rawItem };
        const directUrl = item?.directUrl || item?.direct_url || "";
        if (!directUrl) continue;
        const previous = mergedByUrl.get(directUrl) || {};
        const merged = { ...previous, ...item, directUrl };
        merged.videoUrl = item?.videoUrl || item?.video_url || previous.videoUrl || previous.video_url || "";
        merged.title = item?.title || previous.title || merged.videoUrl || "YouTube動画";
        let expiry = Number(item?.expiresAtMs ?? item?.expires_at_ms ?? previous.expiresAtMs ?? previous.expires_at_ms);
        if (!Number.isFinite(expiry) || expiry <= 0) {
          try {
            const value = new URL(directUrl).searchParams.get("expire");
            expiry = value && /^\d+$/.test(value) ? Number(value) * 1000 : 0;
          } catch (_) { expiry = 0; }
        }
        merged.expiresAtMs = expiry || null;
        merged.createdAtMs = Number(item?.createdAtMs || item?.created_at_ms || previous.createdAtMs || previous.created_at_ms || 0);
        mergedByUrl.set(directUrl, merged);
      }
      return [...mergedByUrl.values()]
        .sort((a, b) => Number(b.createdAtMs || 0) - Number(a.createdAtMs || 0))
        .slice(0, settings.limit || 20);
    };

    const validSaved = mergeNativeEntries(nativeEntries);
    const expiredSaved = mergeNativeEntries(nativeExpiredEntries);
    ui.validLinksTab.classList.toggle("active", savedLinksCategory === "valid");
    ui.expiredLinksTab.classList.toggle("active", savedLinksCategory === "expired");
    ui.validLinksTab.setAttribute("aria-selected", String(savedLinksCategory === "valid"));
    ui.expiredLinksTab.setAttribute("aria-selected", String(savedLinksCategory === "expired"));
    ui.historyLimitSelect.value = String(settings.limit || 20);

    if (nativeEntries.length === 0 && nativeExpiredEntries.length === 0 && nativeError) {
      const errorKey = JSON.stringify(["error", savedLinksCategory, settings.limit, nativeError]);
      if (savedLinksRenderKey !== errorKey) {
        const error = document.createElement("div");
        error.className = "saved-links-empty";
        error.textContent = `${nativeError}\nTXTから履歴を読み込めませんでした`;
        ui.savedLinksList.replaceChildren(error);
        savedLinksRenderKey = errorKey;
      }
      return;
    }

    const saved = savedLinksCategory === "expired" ? expiredSaved : validSaved;
    const renderKey = JSON.stringify([
      savedLinksCategory,
      settings.limit,
      saved.map((item) => [item.directUrl, item.videoUrl, item.title, item.createdAtMs, item.expiresAtMs])
    ]);
    if (renderKey === savedLinksRenderKey) {
      updateSavedLinksExpiryLabels();
      return;
    }
    savedLinksRenderKey = renderKey;

    if (saved.length === 0) {
      const empty = document.createElement("div");
      empty.className = "saved-links-empty";
      empty.textContent = savedLinksCategory === "expired" ? "期限切れのリンクはありません" : "有効なリンクはありません";
      ui.savedLinksList.replaceChildren(empty);
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const item of saved) {
      const card = document.createElement("article");
      card.className = "saved-link-item";
      card.tabIndex = 0;
      card.setAttribute("role", "link");
      card.title = "クリックすると元のYouTube動画を開きます";
      const openOriginalVideo = () => {
        if (item.videoUrl) window.open(item.videoUrl, "_blank", "noopener,noreferrer");
      };
      card.addEventListener("click", (event) => {
        if (event.target.closest("button, a, select, input")) return;
        openOriginalVideo();
      });
      card.addEventListener("keydown", (event) => {
        if ((event.key === "Enter" || event.key === " ") && event.target === card) {
          event.preventDefault();
          openOriginalVideo();
        }
      });
      const row = document.createElement("div");
      row.className = "saved-link-main";
      const thumbnailWrap = document.createElement("div");
      thumbnailWrap.className = "saved-link-thumbnail-wrap";
      const thumbnail = document.createElement("img");
      thumbnail.className = "saved-link-thumbnail";
      const videoId = getYoutubeVideoId(item.videoUrl || "");
      thumbnail.src = videoId ? `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/mqdefault.jpg` : "";
      thumbnail.alt = "YouTube動画のサムネイル";
      thumbnail.loading = "lazy";
      thumbnail.referrerPolicy = "no-referrer";
      thumbnail.addEventListener("error", () => { thumbnailWrap.hidden = true; }, { once: true });
      thumbnailWrap.append(thumbnail);

      const info = document.createElement("div");
      info.className = "saved-link-info";
      const title = document.createElement("div");
      title.className = "saved-link-title";
      title.textContent = item.title || item.videoUrl || "YouTube動画";
      const expiry = document.createElement("div");
      expiry.className = "saved-link-expiry";
      expiry.dataset.expiresAt = String(Number(item.expiresAtMs) || 0);
      expiry.textContent = formatSavedLinkExpiry(Number(item.expiresAtMs));
      info.append(title, expiry);
      row.append(thumbnailWrap, info);
      card.append(row);

      const actions = document.createElement("div");
      actions.className = "saved-link-actions";
      const regenerate = document.createElement("button");
      regenerate.type = "button";
      regenerate.className = "action saved-link-regenerate";
      regenerate.textContent = "再生成";
      regenerate.addEventListener("click", async (event) => {
        event.stopPropagation();
        regenerate.disabled = true;
        regenerate.textContent = "再生成中...";
        try {
          setSavedLinksPanelOpen(false);
          setPanelOpen(true);
          ui.panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
          generationState.videoUrl = item.videoUrl || "";
          generationState.resultUrl = "";
          generationState.expirySeconds = null;
          if (ui.videoUrl) ui.videoUrl.value = item.videoUrl || "";
          renderState();
          await generateCurrentVideo(true, item.videoUrl, item.title || "", item.directUrl);
        } catch (error) {
          regenerate.disabled = false;
          regenerate.textContent = "再生成";
          setStatus("再生成に失敗しました", "error", error.message || String(error));
        }
      });
      actions.append(regenerate);

      const expired = savedLinksCategory === "expired";
      const rightButton = document.createElement("button");
      rightButton.type = "button";
      rightButton.className = expired ? "action saved-link-copy danger" : "action saved-link-copy primary";
      rightButton.textContent = expired ? "リストから削除" : "リンクをコピー";
      rightButton.title = expired ? "期限切れの履歴をリストから削除" : "このリンクをコピー";
      rightButton.addEventListener("click", async (event) => {
        event.stopPropagation();
        if (expired) {
          await removeSavedLinkHistory(item.directUrl);
          return;
        }
        const copied = await copyText(item.directUrl);
        rightButton.textContent = copied ? "コピーしました" : "コピーできませんでした";
        setTimeout(() => { rightButton.textContent = "リンクをコピー"; }, 1800);
      });
      actions.append(rightButton);
      card.append(actions);
      fragment.append(card);
    }
    ui.savedLinksList.replaceChildren(fragment);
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
      *, *::before, *::after { box-sizing:border-box; -webkit-user-select:none; user-select:none; }
      input,textarea { -webkit-user-select:text; user-select:text; }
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
        appearance:none; border:1px solid #b5a8ff; min-height:36px; padding:0 12px; border-radius:7px;
        display:inline-flex; align-items:center; justify-content:center; gap:8px;
        /* Use the neighboring buttons' blue-gray outline color as a fully opaque fill. */
        background:#7893b2; color:#142236; cursor:pointer;
        font:600 13px/1 Roboto,Arial,sans-serif; white-space:nowrap;
        box-shadow:0 1px 3px rgba(0,0,0,.22);
        transition:background .14s ease,color .14s ease,border-color .14s ease,box-shadow .14s ease;
      }
      .trigger:hover:not(:disabled),.trigger:focus-visible { background:#89a3c1; border-color:#d0c8ff; outline:none; box-shadow:0 0 0 1px rgba(181,168,255,.22),0 2px 8px rgba(0,0,0,.24); }
      .trigger[aria-expanded="true"] { background:#637f9f; border-color:#c0b5ff; color:#fff; }
      .trigger svg { width:22px; height:22px; flex:0 0 22px; }
      /* Shorts uses the same trigger as a compact round icon button, so give its link icon extra visual weight. */
      .root.shorts-mode .trigger svg { width:24px; height:24px; flex:0 0 24px; }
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
      .saved-link-expired { margin:0 0 8px; color:#ff8f8f; font-size:11px; font-weight:800; }
      .action.danger { border-color:#b94b55; background:#9f303b; color:#fff; }
      .action.danger:hover:not(:disabled) { background:#c13d49; }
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
      .extension-update-card { padding:11px; margin:0 0 12px; border:1px solid #6257a6; border-radius:8px; background:linear-gradient(145deg,#292443,#182535); }
      .extension-update-head { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:9px; }
      .extension-update-title { color:#f3f0ff; font-size:12px; font-weight:800; }
      .extension-update-badge { padding:3px 8px; border-radius:999px; color:#d7d0ff; background:#403866; font-size:10px; font-weight:700; white-space:nowrap; }
      .extension-update-badge.good { color:#9be6c9; background:#1d3b34; }
      .extension-update-badge.warn { color:#ffe0a0; background:#59451f; }
      .extension-update-badge.bad { color:#ffb7b7; background:#512d39; }
      .extension-update-grid { display:grid; grid-template-columns:1fr 1fr; gap:7px; margin-bottom:9px; }
      .extension-update-cell { min-width:0; padding:7px 8px; border-radius:6px; background:#101c2a; }
      .extension-update-label { display:block; margin-bottom:4px; color:#a99fe0; font-size:10px; }
      .extension-update-value { display:block; color:#f0edff; font-size:11px; overflow-wrap:anywhere; }
      .extension-update-notes { max-height:180px; overflow:auto; margin:0 0 9px; padding:9px; border:1px solid #514783; border-radius:7px; background:#111522; color:#e7e4ff; font-size:10px; line-height:1.6; overflow-wrap:anywhere; scrollbar-width:thin; scrollbar-color:#8c7bff #111522; }
      .extension-update-notes[hidden] { display:none !important; }
      .extension-update-notes p { margin:4px 0; }
      .extension-update-notes .changelog-md-heading { margin:9px 0 4px; color:#c9c0ff; font-size:11px; line-height:1.4; font-weight:800; }
      .extension-update-notes .changelog-md-heading:first-child { margin-top:0; }
      .extension-update-notes .changelog-md-heading.depth-1 { font-size:13px; }
      .extension-update-notes .changelog-md-heading.depth-2 { font-size:12px; }
      .extension-update-notes .changelog-md-heading.depth-3 { font-size:11px; }
      .extension-update-notes .changelog-md-heading.depth-4,.extension-update-notes .changelog-md-heading.depth-5,.extension-update-notes .changelog-md-heading.depth-6 { font-size:10px; }
      .extension-update-notes ul,.extension-update-notes ol { margin:4px 0 6px; padding-left:18px; }
      .extension-update-notes li { margin:2px 0; }
      .extension-update-notes code { padding:1px 4px; border-radius:4px; background:#29283d; color:#dcd6ff; }
      .extension-update-notes a { color:#a9caff; text-decoration:underline; }
      .extension-update-notes hr { border:0; border-top:1px solid #514783; margin:7px 0; }
      .extension-update-notice { margin:0 0 8px; color:#ffb8b8; font-size:11px; font-weight:800; line-height:1.65; white-space:pre-line; }
      .extension-update-notice[hidden],.extension-update-booth[hidden] { display:none !important; }
      .extension-update-booth { display:block; width:100%; min-height:38px; margin:0 0 10px; border:1px solid #ff6b75; border-radius:7px; padding:0 12px; background:#c6283d; color:#fff; cursor:pointer; font:800 11px/1 Roboto,Arial,sans-serif; box-shadow:0 2px 7px #0005; }
      .extension-update-booth:hover { background:#e13a50; }
      .extension-update-actions { display:flex; gap:8px; }
      .extension-update-actions button { flex:1; min-width:0; }
      .extension-update-check { width:100%; min-height:34px; border:1px solid #7669bd; border-radius:6px; padding:0 10px; background:#51458b; color:#fff; cursor:pointer; font:700 11px/1 Roboto,Arial,sans-serif; }
      .extension-update-check:hover:not(:disabled) { background:#6557a7; }
      .extension-update-check:disabled { opacity:.55; cursor:default; }
      .version-category-tabs { display:flex; align-items:stretch; gap:0; margin:0 0 11px; border-bottom:1px solid #4b526d; }
      .version-category-tab { flex:1; min-width:0; min-height:35px; border:0; border-bottom:2px solid transparent; border-radius:0; padding:7px 4px 8px; background:transparent; color:#929bb0; cursor:pointer; font:700 10px/1.25 Roboto,Arial,sans-serif; transition:color .15s ease,border-color .15s ease,background .15s ease; }
      .version-category-tab:hover { color:#e2ddff; background:#ffffff08; }
      .version-category-tab.active { color:#e5e0ff; border-bottom-color:#a99dff; }
      .version-category-content[hidden] { display:none !important; }
      .extension-update-notes::-webkit-scrollbar,.version-panel::-webkit-scrollbar { width:8px; height:8px; }
      .extension-update-notes::-webkit-scrollbar-track,.version-panel::-webkit-scrollbar-track { border-radius:999px; background:#111522; }
      .extension-update-notes::-webkit-scrollbar-thumb,.version-panel::-webkit-scrollbar-thumb { border:2px solid #111522; border-radius:999px; background:linear-gradient(180deg,#a99dff,#7462f2); }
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
      .saved-links-list { max-height:400px; overflow:auto; padding-right:4px; scrollbar-width:thin; scrollbar-color:#8c7bff #111c2a; }
      *::-webkit-scrollbar-button,
      *::-webkit-scrollbar-button:single-button,
      *::-webkit-scrollbar-button:vertical:decrement,
      *::-webkit-scrollbar-button:vertical:increment,
      *::-webkit-scrollbar-button:horizontal:decrement,
      *::-webkit-scrollbar-button:horizontal:increment { display:none !important; width:0 !important; height:0 !important; }
      .saved-links-list::-webkit-scrollbar,.panel::-webkit-scrollbar { width:8px; height:8px; }
      .saved-links-list::-webkit-scrollbar-track,.panel::-webkit-scrollbar-track { border-radius:999px; background:#111c2a; }
      .saved-links-list::-webkit-scrollbar-thumb,.panel::-webkit-scrollbar-thumb { min-height:28px; border:2px solid #111c2a; border-radius:999px; background:linear-gradient(180deg,#a99dff,#7462f2); }
      .saved-links-list::-webkit-scrollbar-thumb:hover,.panel::-webkit-scrollbar-thumb:hover { background:linear-gradient(180deg,#c0b7ff,#8c7bff); }
      .saved-links-list::-webkit-scrollbar-corner,.panel::-webkit-scrollbar-corner { background:#111c2a; }
      .saved-links-empty { padding:16px 8px; color:#aebdd0; text-align:center; font-size:12px; }
      .saved-history-limit { display:flex; align-items:center; justify-content:space-between; gap:10px; margin:0 0 10px; color:#c5d1df; font-size:11px; font-weight:700; }
      .saved-history-limit select { min-width:88px; border:1px solid #536981; border-radius:6px; padding:6px 8px; background:#111c2a; color:#eff6ff; font:600 11px Roboto,Arial,sans-serif; }
      .saved-links-category-tabs { margin:0 0 10px; }
      .saved-link-item { cursor:pointer; min-width:0; padding:10px; margin:0 0 8px; border:1px solid rgba(255,255,255,.1); border-radius:7px; background:rgba(16,28,42,.78); transition:border-color .16s ease,background .16s ease,box-shadow .16s ease; }
      .saved-link-item:hover { border-color:rgba(169,157,255,.62); background:rgba(38,43,68,.92); box-shadow:0 0 0 1px rgba(169,157,255,.2),0 0 12px rgba(140,123,255,.17); }
      .saved-link-item:focus-visible { outline:2px solid rgba(169,157,255,.8); outline-offset:2px; box-shadow:0 0 0 1px rgba(169,157,255,.2),0 0 12px rgba(140,123,255,.17); }
      .saved-link-main { display:flex; align-items:flex-start; gap:10px; min-width:0; }
      .saved-link-thumbnail-wrap { position:relative; width:112px; height:63px; flex:0 0 112px; overflow:hidden; border-radius:5px; background:#0b1420; }
      .saved-link-thumbnail-wrap[hidden] { display:none; }
      .saved-link-thumbnail { display:block; width:100%; height:100%; object-fit:cover; }
      .saved-link-info { min-width:0; flex:1; }
      .saved-link-title { margin-bottom:7px; color:#f3f7fc; font-size:12px; font-weight:700; overflow-wrap:anywhere; }
      .saved-link-expiry { color:#c5d1df; font-size:10px; line-height:1.55; white-space:pre-line; }
      .saved-link-actions { display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-top:9px; }
      .saved-link-actions .action { width:100%; margin:0; }
      .saved-link-copy { background:rgba(43,64,88,.58); }
      .saved-link-copy:hover { background:rgba(56,85,116,.72); }
      .saved-link-copy.primary { border-color:#5288c5; background:#356ba5; color:#fff; }
      .saved-link-copy.primary:hover { background:#427fbd; }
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
    hint.textContent = "";
    hint.hidden = true;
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
    resultLabel.textContent = "生成したリンク";
    const resultUrlField = document.createElement("textarea");
    resultUrlField.readOnly = true;
    resultUrlField.rows = 2;
    resultUrlField.spellcheck = false;
    resultUrlField.placeholder = "生成されたリンクがここに表示されます";
    resultUrlField.hidden = true;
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
    const historyLimitRow = document.createElement("div");
    historyLimitRow.className = "saved-history-limit";
    const historyLimitLabel = document.createElement("label");
    historyLimitLabel.textContent = "履歴の最大保存数";
    historyLimitLabel.htmlFor = "vrc-saved-history-limit";
    const historyLimitSelect = document.createElement("select");
    historyLimitSelect.id = "vrc-saved-history-limit";
    for (const limit of HISTORY_LIMITS) {
      const option = document.createElement("option");
      option.value = String(limit);
      option.textContent = `${limit}件`;
      historyLimitSelect.append(option);
    }
    historyLimitSelect.value = "20";
    historyLimitSelect.addEventListener("change", async () => {
      const limit = HISTORY_LIMITS.includes(Number(historyLimitSelect.value)) ? Number(historyLimitSelect.value) : 20;
      const current = await getHistorySettings();
      const keep = (current.archive || []).slice(0, limit);
      const hidden = new Set(current.hidden || []);
      (current.archive || []).slice(limit).forEach((entry) => hidden.add(entry.directUrl));
      if (globalThis.chrome?.storage?.local) {
        await new Promise((resolve) => chrome.storage.local.set({ [HISTORY_LIMIT_KEY]: limit }, resolve));
      }
      await saveHistory(keep, [...hidden]);
      refreshSavedLinks();
    });
    historyLimitRow.append(historyLimitLabel, historyLimitSelect);
    const savedLinksCategoryTabs = document.createElement("div");
    savedLinksCategoryTabs.className = "version-category-tabs saved-links-category-tabs";
    savedLinksCategoryTabs.setAttribute("role", "tablist");
    savedLinksCategoryTabs.setAttribute("aria-label", "生成したリンクのカテゴリ");
    const validLinksTab = document.createElement("button");
    validLinksTab.type = "button";
    validLinksTab.className = "version-category-tab active";
    validLinksTab.textContent = "有効なリンク";
    validLinksTab.setAttribute("role", "tab");
    validLinksTab.setAttribute("aria-selected", "true");
    const expiredLinksTab = document.createElement("button");
    expiredLinksTab.type = "button";
    expiredLinksTab.className = "version-category-tab";
    expiredLinksTab.textContent = "期限切れのリンク";
    expiredLinksTab.setAttribute("role", "tab");
    expiredLinksTab.setAttribute("aria-selected", "false");
    savedLinksCategoryTabs.append(validLinksTab, expiredLinksTab);
    const savedLinksList = document.createElement("div");
    savedLinksList.className = "saved-links-list";
    savedLinksPanel.append(savedLinksHead, historyLimitRow, savedLinksCategoryTabs, savedLinksList);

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
    versionTitle.textContent = "更新確認";
    const versionClose = document.createElement("button");
    versionClose.type = "button";
    versionClose.className = "close";
    versionClose.setAttribute("aria-label", "閉じる");
    versionClose.textContent = "×";
    versionHead.append(versionTitle, versionClose);

    const versionIntro = document.createElement("p");
    versionIntro.className = "version-intro";
    versionIntro.textContent = "確認結果は約30分キャッシュされます。各ツールの「更新を確認」から状態を確認し、更新がある場合は隣の「更新する」を押してください。\n未導入のツールは初回セットアップボタンからまとめてインストールできます。";


    const versionCategoryTabs = document.createElement("div");
    versionCategoryTabs.className = "version-category-tabs";
    versionCategoryTabs.setAttribute("role", "tablist");
    versionCategoryTabs.setAttribute("aria-label", "更新確認のカテゴリ");
    const toolUpdateTab = document.createElement("button");
    toolUpdateTab.type = "button";
    toolUpdateTab.className = "version-category-tab active";
    toolUpdateTab.textContent = "ツールの更新確認";
    toolUpdateTab.setAttribute("role", "tab");
    toolUpdateTab.setAttribute("aria-selected", "true");
    const extensionUpdateTab = document.createElement("button");
    extensionUpdateTab.type = "button";
    extensionUpdateTab.className = "version-category-tab";
    extensionUpdateTab.textContent = "拡張機能の更新確認";
    extensionUpdateTab.setAttribute("role", "tab");
    extensionUpdateTab.setAttribute("aria-selected", "false");
    versionCategoryTabs.append(toolUpdateTab, extensionUpdateTab);

    const toolUpdateCategory = document.createElement("div");
    toolUpdateCategory.className = "version-category-content";
    const extensionUpdateCategory = document.createElement("div");
    extensionUpdateCategory.className = "version-category-content";
    extensionUpdateCategory.hidden = true;
    function setVersionCategory(category) {
      const showExtension = category === "extension";
      toolUpdateTab.classList.toggle("active", !showExtension);
      extensionUpdateTab.classList.toggle("active", showExtension);
      toolUpdateTab.setAttribute("aria-selected", String(!showExtension));
      extensionUpdateTab.setAttribute("aria-selected", String(showExtension));
      toolUpdateCategory.hidden = showExtension;
      extensionUpdateCategory.hidden = !showExtension;
    }
    toolUpdateTab.addEventListener("click", () => setVersionCategory("tool"));
    extensionUpdateTab.addEventListener("click", () => setVersionCategory("extension"));

    const extensionUpdateCard = document.createElement("section");
    extensionUpdateCard.className = "extension-update-card";
    const extensionUpdateHead = document.createElement("div");
    extensionUpdateHead.className = "extension-update-head";
    const extensionUpdateTitle = document.createElement("strong");
    extensionUpdateTitle.className = "extension-update-title";
    extensionUpdateTitle.textContent = "拡張機能の更新確認";
    const extensionUpdateBadge = document.createElement("span");
    extensionUpdateBadge.className = "extension-update-badge";
    extensionUpdateBadge.textContent = "未確認";
    extensionUpdateHead.append(extensionUpdateTitle, extensionUpdateBadge);
    const extensionUpdateGrid = document.createElement("div");
    extensionUpdateGrid.className = "extension-update-grid";
    function makeExtensionVersionCell(labelText, valueText) {
      const cell = document.createElement("div");
      cell.className = "extension-update-cell";
      const label = document.createElement("span");
      label.className = "extension-update-label";
      label.textContent = labelText;
      const value = document.createElement("strong");
      value.className = "extension-update-value";
      value.textContent = valueText;
      cell.append(label, value);
      return { cell, value };
    }
    const extensionCurrent = makeExtensionVersionCell("インストール済み", `v${chrome.runtime.getManifest().version}`);
    const extensionLatest = makeExtensionVersionCell("GitHub最新版", "未確認");
    extensionUpdateGrid.append(extensionCurrent.cell, extensionLatest.cell);
    const extensionUpdateNotes = document.createElement("div");
    extensionUpdateNotes.className = "extension-update-notes";
    extensionUpdateNotes.hidden = true;
    const extensionUpdateNotice = document.createElement("div");
    extensionUpdateNotice.className = "extension-update-notice";
    extensionUpdateNotice.textContent = "拡張機能の更新があります！BOOTHから最新版をダウンロードしてください\n拡張機能は一度削除し、再度拡張機能の最新版を読み込んでください";
    extensionUpdateNotice.hidden = true;
    const extensionBoothButton = document.createElement("button");
    extensionBoothButton.type = "button";
    extensionBoothButton.className = "extension-update-booth";
    extensionBoothButton.textContent = "BOOTHから最新版をダウンロード";
    extensionBoothButton.hidden = true;
    const extensionUpdateActions = document.createElement("div");
    extensionUpdateActions.className = "extension-update-actions";
    const extensionUpdateCheckButton = document.createElement("button");
    extensionUpdateCheckButton.type = "button";
    extensionUpdateCheckButton.className = "extension-update-check";
    extensionUpdateCheckButton.textContent = "拡張機能の更新を確認";
    extensionUpdateActions.append(extensionUpdateCheckButton);
    extensionUpdateCard.append(extensionUpdateHead, extensionUpdateGrid, extensionUpdateNotes, extensionUpdateNotice, extensionBoothButton, extensionUpdateActions);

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

    toolUpdateCategory.append(versionIntro, ytVersionUi.item, denoVersionUi.item, firstSetupButton, checkVersionsButton, versionMessage);
    extensionUpdateCategory.append(extensionUpdateCard);
    versionPanel.append(versionHead, versionCategoryTabs, toolUpdateCategory, extensionUpdateCategory);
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
      extensionUpdateBadge,
      extensionCurrentVersion: extensionCurrent.value,
      extensionLatestVersion: extensionLatest.value,
      extensionUpdateNotes,
      extensionUpdateNotice,
      extensionBoothButton,
      extensionUpdateCheckButton,
      setVersionCategory,
      savedLinksPanel,
      savedLinksTriggerButton,
      savedLinksCloseButton,
      savedLinksList,
      historyLimitSelect,
      validLinksTab,
      expiredLinksTab,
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
      const directUrl = generationState.resultUrl;
      if (generationState.expirySeconds && generationState.expirySeconds * 1000 <= Date.now()) {
        await removeSavedLinkHistory(directUrl);
        generationState.resultUrl = "";
        generationState.expirySeconds = null;
        renderState();
        return;
      }
      const ok = await copyText(directUrl);
      detail.textContent = ok ? "リンクをクリップボードにコピーしました" : "コピーできませんでした。";
    });

    versionTrigger.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const opening = versionPanel.hidden;
      setVersionPanelOpen(opening);
      if (opening && !versionState.extensionChecked && !versionState.extensionChecking) checkExtensionUpdate(false);
    });
    versionClose.addEventListener("click", () => setVersionPanelOpen(false));
    extensionUpdateCheckButton.addEventListener("click", () => checkExtensionUpdate(true));
    extensionBoothButton.addEventListener("click", () => window.open(EXTENSION_BOOTH_URL, "_blank", "noopener,noreferrer"));
    savedLinksTriggerButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      setSavedLinksPanelOpen(savedLinksPanel.hidden);
    });
    savedLinksCloseButton.addEventListener("click", () => setSavedLinksPanelOpen(false));
    validLinksTab.addEventListener("click", () => {
      savedLinksCategory = "valid";
      renderSavedLinksFromCache();
    });
    expiredLinksTab.addEventListener("click", () => {
      savedLinksCategory = "expired";
      renderSavedLinksFromCache();
    });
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

  const EXTENSION_CHANGELOG_URL = "https://raw.githubusercontent.com/N0A-vrc/VRChat-YouTube-Link-Generator/main/CHANGELOG.md";
  const EXTENSION_BOOTH_URL = "https://n0a-tools.booth.pm/items/9384757";

  function compareExtensionVersions(a, b) {
    const aa = String(a).split(".").map((part) => Number.parseInt(part, 10) || 0);
    const bb = String(b).split(".").map((part) => Number.parseInt(part, 10) || 0);
    for (let i = 0; i < Math.max(aa.length, bb.length); i += 1) {
      const diff = (aa[i] || 0) - (bb[i] || 0);
      if (diff) return diff > 0 ? 1 : -1;
    }
    return 0;
  }

  function parseLatestExtensionChangelog(markdown) {
    const headings = [...markdown.matchAll(/^##\s+\[([^\]]+)\](?:\s+-[^\r\n]*)?\s*$/gm)];
    if (!headings.length) return null;
    const first = headings[0];
    const start = first.index + first[0].length;
    const end = headings[1] ? headings[1].index : markdown.length;
    return { version: first[1].trim(), notes: markdown.slice(start, end).trim() };
  }

  function appendExtensionChangelogInline(parent, text) {
    const tokenPattern = /(\[[^\]]+\]\(https?:\/\/[^)\s]+\)|\*\*.+?\*\*|`[^`]+`|\*[^*]+\*)/g;
    let lastIndex = 0;
    for (const match of text.matchAll(tokenPattern)) {
      if (match.index > lastIndex) parent.append(document.createTextNode(text.slice(lastIndex, match.index)));
      const token = match[0];
      if (token.startsWith('**')) {
        const strong = document.createElement('strong');
        strong.textContent = token.slice(2, -2);
        parent.append(strong);
      } else if (token.startsWith('`')) {
        const code = document.createElement('code');
        code.textContent = token.slice(1, -1);
        parent.append(code);
      } else if (token.startsWith('*')) {
        const em = document.createElement('em');
        em.textContent = token.slice(1, -1);
        parent.append(em);
      } else {
        const linkMatch = token.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
        if (linkMatch) {
          const link = document.createElement('a');
          link.textContent = linkMatch[1];
          link.href = linkMatch[2];
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          parent.append(link);
        }
      }
      lastIndex = match.index + token.length;
    }
    if (lastIndex < text.length) parent.append(document.createTextNode(text.slice(lastIndex)));
  }

  function renderExtensionChangelogMarkdown(container, markdown, titleText = '') {
    container.replaceChildren();
    if (titleText) {
      const title = document.createElement('strong');
      title.className = 'changelog-heading';
      title.textContent = titleText;
      container.append(title);
    }
    let paragraph = [];
    let list = null;
    let listType = '';
    const closeList = () => { list = null; listType = ''; };
    const flushParagraph = () => {
      if (!paragraph.length) return;
      const p = document.createElement('p');
      paragraph.forEach((line, index) => {
        if (index) p.append(document.createElement('br'));
        appendExtensionChangelogInline(p, line);
      });
      container.append(p);
      paragraph = [];
    };
    for (const line of String(markdown || '').replace(/\r/g, '').split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) { flushParagraph(); closeList(); continue; }
      const heading = trimmed.match(/^(#{1,6})\s+(.+)$/);
      if (heading) {
        flushParagraph(); closeList();
        const h = document.createElement('h3');
        h.className = `changelog-md-heading depth-${heading[1].length}`;
        appendExtensionChangelogInline(h, heading[2]);
        container.append(h);
        continue;
      }
      if (/^(---+|\*\*\*+|___+)$/.test(trimmed)) {
        flushParagraph(); closeList(); container.append(document.createElement('hr')); continue;
      }
      const bullet = trimmed.match(/^[-*+]\s+(.+)$/);
      const numbered = trimmed.match(/^\d+[.)]\s+(.+)$/);
      if (bullet || numbered) {
        flushParagraph();
        const type = bullet ? 'ul' : 'ol';
        if (!list || listType !== type) {
          closeList(); list = document.createElement(type); listType = type;
          container.append(list);
        }
        const li = document.createElement('li');
        appendExtensionChangelogInline(li, (bullet || numbered)[1]);
        list.append(li);
        continue;
      }
      closeList();
      paragraph.push(trimmed);
    }
    flushParagraph();
  }

  async function checkExtensionUpdate(showErrors = false) {
    if (!ui || versionState.extensionChecking) return;
    versionState.extensionChecking = true;
    ui.extensionUpdateCheckButton.disabled = true;
    ui.extensionUpdateCheckButton.textContent = "確認中です...";
    ui.extensionUpdateBadge.textContent = "確認中";
    ui.extensionUpdateBadge.className = "extension-update-badge";
    ui.extensionLatestVersion.textContent = "取得中...";
    ui.extensionUpdateNotes.hidden = true;
    ui.extensionUpdateNotice.hidden = true;
    ui.extensionBoothButton.hidden = true;
    ui.versionTriggerButton.classList.remove("has-update-notice");
    try {
      const response = await fetch(`${EXTENSION_CHANGELOG_URL}?t=${Date.now()}`, { cache: "no-store" });
      if (!response.ok) throw new Error(`GitHubから更新履歴を取得できませんでした (HTTP ${response.status})`);
      const markdown = await response.text();
      const latest = parseLatestExtensionChangelog(markdown);
      if (!latest || !/^\d+(?:\.\d+){1,3}$/.test(latest.version)) throw new Error("CHANGELOG.mdから最新バージョンを読み取れませんでした");
      const current = chrome.runtime.getManifest().version;
      ui.extensionLatestVersion.textContent = `v${latest.version}`;
      const comparison = compareExtensionVersions(latest.version, current);
      versionState.extensionUpdateAvailable = comparison > 0;
      if (comparison > 0) {
        ui.setVersionCategory("extension");
        ui.extensionUpdateBadge.textContent = "更新あり";
        ui.extensionUpdateBadge.className = "extension-update-badge warn";
        ui.versionTriggerButton.classList.add("has-update-notice");
        renderExtensionChangelogMarkdown(ui.extensionUpdateNotes, latest.notes || "更新内容の記載はありません", `v${latest.version} の更新内容`);
        ui.extensionUpdateNotes.hidden = false;
        ui.extensionUpdateNotice.hidden = false;
        ui.extensionBoothButton.hidden = false;
      } else if (comparison === 0) {
        // Keep the currently selected category. A manual check from the
        // extension tab should show "最新版" in that same tab.
        ui.extensionUpdateBadge.textContent = "最新版";
        ui.extensionUpdateBadge.className = "extension-update-badge good";
      } else {
        // Keep the extension category visible even if GitHub's changelog is behind.
        ui.extensionUpdateBadge.textContent = "GitHub側が古い";
        ui.extensionUpdateBadge.className = "extension-update-badge warn";
      }
      versionState.extensionChecked = true;
    } catch (error) {
      versionState.extensionUpdateAvailable = null;
      ui.extensionLatestVersion.textContent = "取得できません";
      ui.extensionUpdateBadge.textContent = "確認失敗";
      ui.extensionUpdateBadge.className = "extension-update-badge bad";
      if (showErrors) {
        versionState.message = error.message || "拡張機能の更新確認に失敗しました";
        versionState.messageKind = "error";
        renderVersionState();
      }
    } finally {
      versionState.extensionChecking = false;
      ui.extensionUpdateCheckButton.disabled = false;
      ui.extensionUpdateCheckButton.textContent = "拡張機能の更新を確認";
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
        (versionState.ytUpdateAvailable === true || versionState.denoUpdateAvailable === true || versionState.extensionUpdateAvailable === true)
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

  async function generateCurrentVideo(force = false, requestedVideoUrl = "", requestedTitle = "", replaceOldDirectUrl = "") {
    const videoUrl = requestedVideoUrl || currentVideoUrl();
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
      const title = requestedTitle || getCurrentVideoTitle(videoUrl) || videoUrl;
      const videoTitle = title.slice(0, 500);
      setStatus("生成中です...", "info", "yt-dlpでVRChat用の動画直リンクを取得しています");
      renderState();
      chrome.runtime.sendMessage({
        type: NATIVE_MESSAGE_TYPE,
        payload: {
          action: NATIVE_ACTION,
          url: videoUrl,
          title: videoTitle,
          force,
          ...(replaceOldDirectUrl ? { replaceDirectUrl: replaceOldDirectUrl } : {})
        }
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

        // background.js archives the generated record and marks a replaced URL
        // hidden before this callback runs, so no second storage write is needed.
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
      stopSavedLinksPolling();
      savedLinksCache = null;
      savedLinksRenderKey = "";
      savedLinksRefreshPromise = null;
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
      checkExtensionUpdate(false);
      savedLinksCache = null;
      savedLinksRenderKey = "";
      savedLinksRefreshPromise = null;
      stopSavedLinksPolling();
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
