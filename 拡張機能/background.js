const NATIVE_HOST = "com.noa.vrc_youtube_linker";
const HISTORY_ARCHIVE_KEY = "vrcGeneratedLinkArchive";
const HISTORY_HIDDEN_KEY = "vrcGeneratedLinkHidden";
const HISTORY_LIMIT_KEY = "vrcGeneratedLinkLimit";
const HISTORY_LIMITS = [10, 15, 20, 30, 40, 50];
const ALLOWED_ACTIONS = new Set(["check_updates", "update", "update_deno", "generate", "list_generated_links", "import_generated_links", "delete_generated_link"]);
const YOUTUBE_HOSTS = new Set([
  "youtube.com", "www.youtube.com", "m.youtube.com",
  "youtu.be", "youtube-nocookie.com", "www.youtube-nocookie.com"
]);
let nativeRequestQueue = Promise.resolve();

function sanitizeYoutubeUrl(value) {
  try {
    const url = new URL(value);
    if (!YOUTUBE_HOSTS.has(url.hostname)) return value;
    url.searchParams.delete("list");
    url.searchParams.delete("index");
    url.searchParams.delete("t");
    url.searchParams.delete("start_radio");
    url.searchParams.delete("rv");
    return url.href;
  } catch {
    return value;
  }
}

function isTrustedSender(sender) {
  if (sender.id !== chrome.runtime.id) return false;
  if (sender.url && sender.url.startsWith(`chrome-extension://${chrome.runtime.id}/`)) return true;
  try {
    const source = new URL(sender.url || sender.tab?.url || "");
    return source.protocol === "https:" && YOUTUBE_HOSTS.has(source.hostname);
  } catch {
    return false;
  }
}

function callNative(payload) {
  if (typeof chrome.runtime.sendNativeMessage !== "function") {
    return Promise.resolve({
      ok: false,
      error: "この実行環境はNative Messagingに対応していません。CRX Emulatorなどのサンドボックスではなく、通常のChromeまたはEdgeで実行してください"
    });
  }
  return new Promise((resolve) => {
    chrome.runtime.sendNativeMessage(NATIVE_HOST, payload, (response) => {
      const lastError = chrome.runtime.lastError;
      if (lastError) {
        resolve({
          ok: false,
          error: `連携プログラムに接続できません。install.ps1 を実行してから、ブラウザーを再起動してください\n${lastError.message}`
        });
        return;
      }
      resolve(response || { ok: false, error: "連携プログラムから応答がありませんでした" });
    });
  });
}

function enqueueNative(payload) {
  const request = nativeRequestQueue.then(() => callNative(payload), () => callNative(payload));
  nativeRequestQueue = request.catch(() => {});
  return request;
}

function archiveGeneratedLink(payload, response) {
  // History reads are read-only: generated-links.txt already contains the
  // complete records, so copying the same list into chrome.storage on every
  // refresh only adds latency and unnecessary disk writes.
  if (payload.action !== "generate" || !response?.ok || !response.directUrl || !chrome.storage?.local) {
    return Promise.resolve();
  }
  const incoming = [{
    id: response.directUrl,
    videoUrl: payload.url || "",
    title: String(payload.title || payload.url || "YouTube動画").slice(0, 500),
    directUrl: response.directUrl,
    createdAtMs: Date.now(),
    expiresAtMs: null
  }];

  const normalized = incoming.filter((entry) => {
    try {
      if (new URL(entry.directUrl).protocol !== "https:") return false;
    } catch {
      return false;
    }
    if (entry.expiresAtMs === null || entry.expiresAtMs === undefined || !Number.isFinite(Number(entry.expiresAtMs)) || Number(entry.expiresAtMs) <= 0) {
      const parsed = new URL(entry.directUrl);
      const expiry = parsed.searchParams.get("expire");
      if (expiry && /^\d+$/.test(expiry)) entry.expiresAtMs = Number(expiry) * 1000;
    }
    if (payload.action === "generate") {
      const parsed = new URL(entry.directUrl);
      const expiry = parsed.searchParams.get("expire");
      entry.expiresAtMs = expiry && /^\d+$/.test(expiry) ? Number(expiry) * 1000 : null;
    }
    return true;
  });
  if (normalized.length === 0) return Promise.resolve();

  return new Promise((resolve) => {
    chrome.storage.local.get([HISTORY_ARCHIVE_KEY, HISTORY_HIDDEN_KEY, HISTORY_LIMIT_KEY], (data) => {
      if (chrome.runtime.lastError) { resolve(); return; }
      const limitValue = Number(data?.[HISTORY_LIMIT_KEY]);
      const limit = HISTORY_LIMITS.includes(limitValue) ? limitValue : 20;
      const hidden = new Set(Array.isArray(data?.[HISTORY_HIDDEN_KEY]) ? data[HISTORY_HIDDEN_KEY] : []);
      const byUrl = new Map();
      for (const item of Array.isArray(data?.[HISTORY_ARCHIVE_KEY]) ? data[HISTORY_ARCHIVE_KEY] : []) {
        if (item?.directUrl && !hidden.has(item.directUrl)) byUrl.set(item.directUrl, item);
      }
      const replacedUrl = typeof payload.replaceDirectUrl === "string" ? payload.replaceDirectUrl : "";
      if (replacedUrl && replacedUrl !== normalized[0].directUrl) {
        byUrl.delete(replacedUrl);
        hidden.add(replacedUrl);
      }
      for (const entry of normalized) {
        hidden.delete(entry.directUrl);
        if (!hidden.has(entry.directUrl)) byUrl.set(entry.directUrl, entry);
      }
      const sorted = [...byUrl.values()].sort((a, b) => Number(b.createdAtMs || 0) - Number(a.createdAtMs || 0));
      for (const removed of sorted.slice(limit)) hidden.add(removed.directUrl);
      chrome.storage.local.set({
        [HISTORY_ARCHIVE_KEY]: sorted.slice(0, limit),
        [HISTORY_HIDDEN_KEY]: [...hidden].slice(-500)
      }, resolve);
    });
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== "VRC_YT_NATIVE") return false;
  if (!isTrustedSender(sender)) {
    sendResponse({ ok: false, error: "許可されていない送信元からの要求です" });
    return false;
  }

  const payload = { ...(message.payload || {}) };
  if (payload.action === "generate" && typeof payload.url === "string") {
    payload.url = sanitizeYoutubeUrl(payload.url);
  }
  if (!ALLOWED_ACTIONS.has(payload.action)) {
    sendResponse({ ok: false, error: "未対応の操作です" });
    return false;
  }
  if (payload.action === "generate" && (typeof payload.url !== "string" || payload.url.length > 4096)) {
    sendResponse({ ok: false, error: "動画URLの形式が正しくありません" });
    return false;
  }
  if (payload.action === "generate" && (typeof payload.title === "string" && payload.title.length > 500)) {
    sendResponse({ ok: false, error: "動画タイトルが長すぎます" });
    return false;
  }

  enqueueNative(payload)
    .then(async (response) => {
      await archiveGeneratedLink(payload, response);
      sendResponse(response);
    })
    .catch((error) => sendResponse({ ok: false, error: String(error) }));
  return true;
});
