const $ = (id) => document.getElementById(id);
const LEGACY_SAVED_LINKS_KEY = "vrcGeneratedLinks";
let expiryTimer = null;
let generatedLinksTimer = null;
const state = {
  busy: false,
  latestChecked: false,
  statusChecking: false,
  ytUpdateAvailable: null,
  denoUpdateAvailable: null,
  ytHasVersions: false,
  denoHasVersions: false
};

function refreshUpdateButtons() {
  const configs = [
    {
      id: "updateButton",
      checkId: "checkYtButton",
      available: state.ytUpdateAvailable,
      hasVersions: state.ytHasVersions
    },
    {
      id: "denoUpdateButton",
      checkId: "checkDenoButton",
      available: state.denoUpdateAvailable,
      hasVersions: state.denoHasVersions
    }
  ];


  for (const config of configs) {
    const button = $(config.id);
    const checkButton = $(config.checkId);
    checkButton.textContent = state.statusChecking ? "確認中です..." : "更新を確認";
    checkButton.disabled = state.busy || state.statusChecking;
    button.hidden = config.available !== true;
    button.classList.remove("update-available", "up-to-date", "checking", "status-unknown");

    if (state.statusChecking) {
      button.textContent = "確認中です...";
      button.classList.add("checking");
      button.disabled = true;
    } else if (config.available === true) {
      button.textContent = "更新する";
      button.classList.add("update-available");
      button.disabled = state.busy;
    } else if (config.available === false && config.hasVersions) {
      button.textContent = "更新する";
      button.classList.add("up-to-date");
      button.disabled = true;
    } else {
      button.textContent = "更新する";
      button.classList.add("status-unknown");
      button.disabled = true;
    }
  }
}

function setBusy(value, text = "処理しています…") {
  state.busy = value;
  $("generateButton").disabled = value;
  $("checkButton").disabled = value;
  $("currentTabButton").disabled = value;
  $("progress").classList.toggle("hidden", !value);
  $("progressText").textContent = text;
  refreshUpdateButtons();
}

function setStatusChecking() {
  state.statusChecking = true;
  state.latestChecked = false;
  state.ytUpdateAvailable = null;
  state.denoUpdateAvailable = null;
  state.ytHasVersions = false;
  state.denoHasVersions = false;

  $("checkButton").textContent = "確認中です...";
  $("engineBadge").textContent = "確認中です...";
  $("engineBadge").className = "badge pending";
  $("denoBadge").textContent = "確認中です...";
  $("denoBadge").className = "badge pending";
  $("installedVersion").textContent = "確認中です...";
  $("latestVersion").textContent = "確認中です...";
  $("denoInstalledVersion").textContent = "確認中です...";
  $("denoLatestVersion").textContent = "確認中です...";
  refreshUpdateButtons();
}

function setStatusUnavailable(connectionFailed = true) {
  state.statusChecking = false;
  state.latestChecked = false;
  state.ytUpdateAvailable = null;
  state.denoUpdateAvailable = null;
  state.ytHasVersions = false;
  state.denoHasVersions = false;

  $("checkButton").textContent = "両方の最新版を確認";
  $("engineBadge").textContent = connectionFailed ? "未接続" : "確認失敗";
  $("engineBadge").className = "badge bad";
  $("installedVersion").textContent = connectionFailed ? "連携プログラム未接続" : "取得できません";
  $("latestVersion").textContent = "未確認";
  $("denoBadge").textContent = connectionFailed ? "未接続" : "確認失敗";
  $("denoBadge").className = "badge bad";
  $("denoInstalledVersion").textContent = connectionFailed ? "連携プログラム未接続" : "取得できません";
  $("denoLatestVersion").textContent = "未確認";
  refreshUpdateButtons();
}

function showMessage(text, kind = "") {
  const el = $("message");
  if (!text) {
    el.textContent = "";
    el.className = "message hidden";
    return;
  }
  el.textContent = text;
  el.className = `message ${kind}`.trim();
}

function showExpiryInfo(directUrl) {
  const panel = $("expiryInfo");
  if (expiryTimer !== null) {
    clearInterval(expiryTimer);
    expiryTimer = null;
  }
  panel.replaceChildren();
  panel.classList.remove("hidden");

  let expirySeconds;
  try {
    const value = new URL(directUrl).searchParams.get("expire");
    if (value && /^\d+$/.test(value)) {
      const parsed = Number(value);
      if (Number.isSafeInteger(parsed) && parsed > 0) expirySeconds = parsed;
    }
  } catch (_) {
    // An unparseable URL is handled the same way as a URL without expire.
  }

  if (expirySeconds === undefined) {
    panel.textContent = "有効期限を取得できませんでした";
    return;
  }

  const deadline = expirySeconds * 1000;
  if (!Number.isSafeInteger(deadline) || !Number.isFinite(new Date(deadline).getTime())) {
    panel.textContent = "有効期限を取得できませんでした";
    return;
  }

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
  const expiryLabel = document.createElement("div");
  expiryLabel.textContent = `有効期限：${datePart("year")}/${datePart("month")}/${datePart("day")} ${datePart("hour")}:${datePart("minute")}（JST）`;
  const remainingLabel = document.createElement("div");
  const note = document.createElement("span");
  note.className = "expiry-note";
  note.textContent = "YouTube側の仕様により、表示時刻より早く再生できなくなる場合があります。";
  panel.append(expiryLabel, remainingLabel, note);

  const updateRemaining = () => {
    const remainingSeconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    if (remainingSeconds === 0) {
      remainingLabel.textContent = "残り時間：期限切れ";
      if (expiryTimer !== null) {
        clearInterval(expiryTimer);
        expiryTimer = null;
      }
      return;
    }
    const remainingMinutes = Math.ceil(remainingSeconds / 60);
    const hours = Math.floor(remainingMinutes / 60);
    const minutes = remainingMinutes % 60;
    const duration = remainingSeconds < 60
      ? "1分未満"
      : hours > 0
        ? `${hours}時間${minutes > 0 ? `${minutes}分` : ""}`
        : `${minutes}分`;
    remainingLabel.textContent = `残り時間：約${duration}`;
  };

  updateRemaining();
  if (deadline > Date.now()) expiryTimer = setInterval(updateRemaining, 30_000);
}

function setEngineStatus(data) {
  if (!data) return;

  $("checkButton").textContent = "両方の最新版を確認";

  // Update only the component returned by Native Messaging. An explicit
  // yt-dlp update must not clear the previously checked Deno status, and vice versa.
  const hasYtStatus = ["installedVersion", "latestVersion", "updateAvailable"]
    .some((key) => Object.prototype.hasOwnProperty.call(data, key));
  if (hasYtStatus) {
    const installedVersion = data.installedVersion || "";
    const latestVersion = data.latestVersion || "";
    $("installedVersion").textContent = installedVersion || "未インストール";
    $("latestVersion").textContent = latestVersion || "取得できません";

    const badge = $("engineBadge");
    badge.className = "badge";
    if (data.updateAvailable === true) {
      badge.textContent = installedVersion ? "更新あり" : "初回セットアップ";
      badge.classList.add("pending");
    } else if (data.updateAvailable === false && installedVersion && latestVersion) {
      badge.textContent = "最新版";
      badge.classList.add("good");
    } else {
      badge.textContent = "未確認";
      badge.classList.add("bad");
    }

    state.ytUpdateAvailable = typeof data.updateAvailable === "boolean" ? data.updateAvailable : null;
    state.ytHasVersions = Boolean(installedVersion && latestVersion);
  }

  const hasDenoStatus = ["denoInstalledVersion", "denoLatestVersion", "denoUpdateAvailable"]
    .some((key) => Object.prototype.hasOwnProperty.call(data, key));
  if (hasDenoStatus) {
    const denoInstalledVersion = data.denoInstalledVersion || "";
    const denoLatestVersion = data.denoLatestVersion || "";
    $("denoInstalledVersion").textContent = denoInstalledVersion || "未インストール";
    $("denoLatestVersion").textContent = denoLatestVersion || "取得できません";

    const denoBadge = $("denoBadge");
    denoBadge.className = "badge";
    if (data.denoUpdateAvailable === true) {
      denoBadge.textContent = denoInstalledVersion ? "更新あり" : "初回セットアップ";
      denoBadge.classList.add("pending");
    } else if (data.denoUpdateAvailable === false && denoInstalledVersion && denoLatestVersion) {
      denoBadge.textContent = "最新版";
      denoBadge.classList.add("good");
    } else {
      denoBadge.textContent = "未確認";
      denoBadge.classList.add("bad");
    }

    state.denoUpdateAvailable = typeof data.denoUpdateAvailable === "boolean" ? data.denoUpdateAvailable : null;
    state.denoHasVersions = Boolean(denoInstalledVersion && denoLatestVersion);
  }

  state.statusChecking = false;
  state.latestChecked = state.ytHasVersions || state.denoHasVersions;
  refreshUpdateButtons();
}

function updateInstalledVersionLabels(data) {
  if (data?.installedVersion) $("installedVersion").textContent = data.installedVersion;
  if (data?.denoInstalledVersion) $("denoInstalledVersion").textContent = data.denoInstalledVersion;
}

function sendNative(payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: "VRC_YT_NATIVE", payload }, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
      } else {
        resolve(response || { ok: false, error: "応答がありませんでした" });
      }
    });
  });
}

async function loadStatus(showErrors = false) {
  setStatusChecking();
  const result = await sendNative({ action: "check_updates" });
  if (result.ok) {
    setEngineStatus(result);
  } else {
    const errorText = result.error || "更新情報を確認できませんでした";
    const connectionFailed = /連携プログラムに接続できません|Native Messaging Host/i.test(errorText);
    setStatusUnavailable(connectionFailed);
    if (showErrors) showMessage(errorText, "error");
  }
  return result;
}

function normalizeYoutubeVideoUrl(value) {
  try {
    const url = new URL(value);
    if (!["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"].includes(url.hostname)) return value;
    url.searchParams.delete("list");
    url.searchParams.delete("index");
    url.searchParams.delete("t");
    return url.href;
  } catch (_) {
    return value;
  }
}
async function getActiveYoutubeUrl() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.url && /^(https:\/\/)?(www\.|m\.)?youtube\.com\//i.test(tab.url)) return normalizeYoutubeVideoUrl(tab.url);
  if (tab?.url && /^https:\/\/youtu\.be\//i.test(tab.url)) return normalizeYoutubeVideoUrl(tab.url);
  return "";
}

$("currentTabButton").addEventListener("click", async () => {
  const url = await getActiveYoutubeUrl();
  if (url) {
    $("videoUrl").value = url;
    showMessage("現在のタブのURLを入力しました");
  } else {
    showMessage("YouTubeの動画ページを開いてから押してください", "error");
  }
});

async function checkAllVersions() {
  setBusy(true, "yt-dlpとDenoの最新版を確認しています...");
  showMessage("", "");
  const result = await loadStatus(true);
  setBusy(false);
  if (!result.ok) return;
  if (result.statusIsStale) {
    showMessage(
      result.statusMessage || "前回の確認結果を表示しています。最新状態とは限らないため、更新操作は無効です",
      "error"
    );
    return;
  }
  const anyUpdate = Boolean(result.updateAvailable || result.denoUpdateAvailable);
  const summary = anyUpdate
    ? "更新があります。対象ツールの黄色い「更新する」ボタンから個別に更新できます"
    : "yt-dlpとDenoは両方とも最新版です";
  showMessage([result.statusMessage, summary].filter(Boolean).join("\n"), anyUpdate ? "" : "success");
}

$("checkButton").addEventListener("click", checkAllVersions);
$("checkYtButton").addEventListener("click", checkAllVersions);
$("checkDenoButton").addEventListener("click", checkAllVersions);
$("updateButton").addEventListener("click", async () => {
  if (state.ytUpdateAvailable !== true || state.busy) return;
  setBusy(true, "公式配布元からyt-dlpを取得・検証しています...");
  showMessage("", "");
  const result = await sendNative({ action: "update" });
  if (result.ok) {
    setEngineStatus(result);
    showMessage(`yt-dlp ${result.installedVersion} を利用できます`, "success");
  } else {
    showMessage(result.error || "yt-dlpの更新に失敗しました", "error");
  }
  setBusy(false);
});

$("denoUpdateButton").addEventListener("click", async () => {
  if (state.denoUpdateAvailable !== true || state.busy) return;
  setBusy(true, "公式配布元からDenoを取得し、SHA-256とバージョンを検証しています...");
  showMessage("", "");
  const result = await sendNative({ action: "update_deno" });
  if (result.ok) {
    setEngineStatus(result);
    const note = result.denoUpdated ? "更新しました" : "すでに最新版です";
    showMessage(`Deno ${result.denoInstalledVersion}：${note}`, "success");
  } else {
    showMessage(result.error || "Denoの更新に失敗しました", "error");
  }
  setBusy(false);
});

async function copyTextAutomatically(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (_) {
    const field = document.createElement("textarea");
    field.value = text;
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.left = "-9999px";
    document.body.appendChild(field);
    field.focus();
    field.select();
    let copied = false;
    try { copied = document.execCommand("copy"); } catch (_) { copied = false; }
    field.remove();
    return copied;
  }
}

function youtubeVideoId(value) {
  try {
    const url = new URL(value);
    if (url.hostname.endsWith("youtu.be")) return url.pathname.split("/").filter(Boolean)[0] || "";
    const shortsMatch = url.pathname.match(/^\/shorts\/([A-Za-z0-9_-]+)/);
    if (shortsMatch) return shortsMatch[1];
    return url.searchParams.get("v") || "";
  } catch (_) {
    return "";
  }
}

async function activeVideoTitle(videoUrl) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.title && youtubeVideoId(tab.url || "") && youtubeVideoId(tab.url) === youtubeVideoId(videoUrl)) {
      return tab.title.replace(/\s*-\s*YouTube\s*$/, "").trim() || videoUrl;
    }
  } catch (_) {
    // The URL itself remains useful video information when the active tab is unavailable.
  }
  return videoUrl;
}

async function migrateLegacySavedLinks() {
  if (!chrome.storage?.local) return;
  const legacy = await new Promise((resolve) => {
    chrome.storage.local.get(LEGACY_SAVED_LINKS_KEY, (data) => {
      resolve(Array.isArray(data?.[LEGACY_SAVED_LINKS_KEY]) ? data[LEGACY_SAVED_LINKS_KEY] : []);
    });
  });
  if (legacy.length === 0) return;
  const result = await sendNative({ action: "import_generated_links", generatedLinks: legacy });
  if (result.ok) {
    await new Promise((resolve) => chrome.storage.local.remove(LEGACY_SAVED_LINKS_KEY, resolve));
  }
}

function renderGeneratedLinks(entries) {
  const list = $("generatedLinksList");
  const count = $("generatedLinksCount");
  const validEntries = (Array.isArray(entries) ? entries : []).filter((entry) => {
    try { return new URL(entry.directUrl).protocol === "https:"; } catch (_) { return false; }
  });

  list.replaceChildren();
  count.textContent = `${validEntries.length}件`;
  if (validEntries.length === 0) {
    const empty = document.createElement("p");
    empty.className = "generated-links-empty";
    empty.textContent = "生成したリンクはありません";
    list.appendChild(empty);
    return;
  }

  for (const entry of validEntries) {
    const item = document.createElement("div");
    item.className = "generated-link-item";
    item.setAttribute("role", "link");
    item.tabIndex = 0;
    item.setAttribute("aria-label", `${entry.title || entry.videoUrl || "YouTube動画"}を開く`);
    const openVideo = () => chrome.tabs.create({ url: entry.videoUrl });
    item.addEventListener("click", (event) => {
      if (!event.target.closest("button")) openVideo();
    });
    item.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.target.closest("button")) {
        event.preventDefault();
        openVideo();
      }
    });

    const title = document.createElement("span");
    title.className = "generated-link-title";
    title.textContent = entry.title || entry.videoUrl || "YouTube動画";
    const action = document.createElement("button");
    action.type = "button";
    action.className = "generated-link-action";
    action.textContent = "コピー";
    action.title = "このリンクをコピー";
    action.addEventListener("click", async (event) => {
      event.stopPropagation();
      const copied = await copyTextAutomatically(entry.directUrl);
      showMessage(copied ? "履歴のリンクをコピーしました" : "コピーできませんでした", copied ? "success" : "error");
    });
    item.append(title, action);

    const expiry = document.createElement("span");
    expiry.className = "generated-link-expiry";
    if (Number.isFinite(entry.expiresAtMs) && entry.expiresAtMs > 0) {
      expiry.dataset.expiresAt = String(entry.expiresAtMs);
    }
    item.appendChild(expiry);

    if (entry.createdAtMs) {
      const date = new Date(entry.createdAtMs);
      if (Number.isFinite(date.getTime())) {
        const timestamp = document.createElement("span");
        timestamp.className = "generated-link-date";
        timestamp.textContent = new Intl.DateTimeFormat("ja-JP", {
          month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"
        }).format(date);
        item.appendChild(timestamp);
      }
    }
    list.appendChild(item);
  }
  updateGeneratedLinkTimes();
  if (generatedLinksTimer === null) generatedLinksTimer = setInterval(updateGeneratedLinkTimes, 30_000);
}

function updateGeneratedLinkTimes() {
  document.querySelectorAll(".generated-link-expiry").forEach((element) => {
    const deadline = Number(element.dataset.expiresAt);
    if (!Number.isFinite(deadline) || deadline <= 0 || !Number.isFinite(new Date(deadline).getTime())) {
      element.textContent = "有効期限：取得できません";
      return;
    }
    const parts = new Intl.DateTimeFormat("ja-JP-u-ca-gregory", {
      timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    }).formatToParts(new Date(deadline));
    const datePart = (type) => parts.find((part) => part.type === type)?.value || "";
    const remainingSeconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    const remainingMinutes = Math.ceil(remainingSeconds / 60);
    const hours = Math.floor(remainingMinutes / 60);
    const minutes = remainingMinutes % 60;
    const remaining = remainingSeconds === 0 ? "期限切れ"
      : remainingSeconds < 60 ? "1分未満"
        : hours > 0 ? `${hours}時間${minutes > 0 ? `${minutes}分` : ""}` : `${minutes}分`;
    element.textContent = `有効期限：${datePart("year")}/${datePart("month")}/${datePart("day")} ${datePart("hour")}:${datePart("minute")}（JST）　残り時間：${remainingSeconds > 0 ? "約" : ""}${remaining}`;
  });
}

async function refreshGeneratedLinks() {
  const result = await sendNative({ action: "list_generated_links" });
  if (result.ok) {
    renderGeneratedLinks(result.generatedLinks);
    return;
  }
  $("generatedLinksCount").textContent = "取得できません";
  const list = $("generatedLinksList");
  list.replaceChildren();
  const error = document.createElement("p");
  error.className = "generated-links-empty";
  error.textContent = "保存済みリンクを読み込めませんでした";
  list.appendChild(error);
}

$("generateButton").addEventListener("click", async () => {
  const url = normalizeYoutubeVideoUrl($("videoUrl").value.trim());
  $("videoUrl").value = url;
  if (!url) {
    showMessage("YouTube動画URLを入力してください", "error");
    return;
  }
  setBusy(true, "生成中です...");
  await migrateLegacySavedLinks();
  showMessage("生成中です。インストール済みのyt-dlpとDenoで動画リンクを取得しています...", "");
  $("resultUrl").value = "";
  $("expiryInfo").textContent = "";
  $("expiryInfo").classList.add("hidden");
  if (expiryTimer !== null) {
    clearInterval(expiryTimer);
    expiryTimer = null;
  }
  $("copyButton").disabled = true;
  $("resultState").textContent = "生成中です...";

  const title = await activeVideoTitle(url);
  const result = await sendNative({ action: "generate", url, title: title.slice(0, 500) });
  setBusy(false);
  if (result.ok) {
    $("resultUrl").value = result.directUrl;
    await refreshGeneratedLinks();
    showExpiryInfo(result.directUrl);
    $("copyButton").disabled = false;
    const copied = await copyTextAutomatically(result.directUrl);
    $("resultState").textContent = result.cached ? "キャッシュ再利用" : copied ? "生成完了・自動コピー済み" : "生成完了";
    // Generation refreshes the locally installed versions. Latest-version
    // information is checked when the popup opens and cached by the native host.
    updateInstalledVersionLabels(result);
    const copyNote = copied
      ? "\n生成したリンクをクリップボードに自動コピーしました"
      : "\n自動コピーできませんでした。下のボタンからコピーしてください";
    showMessage(`${result.cached ? "保存済みリンクを表示しました" : "生成しました！このリンクを動画プレイヤーの「LIVE(AVPro)」で再生してください"}${copyNote}`, "success");
  } else {
    $("resultState").textContent = "生成失敗";
    showMessage(result.error || "リンクの生成に失敗しました", "error");
  }
});

$("copyButton").addEventListener("click", async () => {
  const value = $("resultUrl").value;
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    showMessage("リンクをクリップボードにコピーしました", "success");
  } catch {
    $("resultUrl").focus();
    $("resultUrl").select();
    showMessage("自動コピーできませんでした。選択されたURLを手動でコピーしてください");
  }
});

(async () => {
  refreshUpdateButtons();
  await migrateLegacySavedLinks();
  await refreshGeneratedLinks();
  const url = await getActiveYoutubeUrl();
  if (url) $("videoUrl").value = url;
  loadStatus(false);
})();
