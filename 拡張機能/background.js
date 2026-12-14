const NATIVE_HOST = "com.noa.vrc_youtube_linker";
const ALLOWED_ACTIONS = new Set(["check_updates", "update", "update_deno", "generate", "list_generated_links", "import_generated_links"]);
const YOUTUBE_HOSTS = new Set([
  "youtube.com", "www.youtube.com", "m.youtube.com",
  "youtu.be", "youtube-nocookie.com", "www.youtube-nocookie.com"
]);
let nativeRequestQueue = Promise.resolve();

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

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== "VRC_YT_NATIVE") return false;
  if (!isTrustedSender(sender)) {
    sendResponse({ ok: false, error: "許可されていない送信元からの要求です" });
    return false;
  }

  const payload = message.payload || {};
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
    .then(sendResponse)
    .catch((error) => sendResponse({ ok: false, error: String(error) }));
  return true;
});
