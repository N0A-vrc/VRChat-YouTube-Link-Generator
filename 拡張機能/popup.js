const $ = (id) => document.getElementById(id);
const LEGACY_SAVED_LINKS_KEY = "vrcGeneratedLinks";
const HISTORY_ARCHIVE_KEY = "vrcGeneratedLinkArchive";
const HISTORY_HIDDEN_KEY = "vrcGeneratedLinkHidden";
const HISTORY_LIMIT_KEY = "vrcGeneratedLinkLimit";
const HISTORY_LIMITS = [10, 15, 20, 30, 40, 50];
let currentDirectUrl = "";
let currentVideoUrl = "";
let currentExpired = false;
let expiryTimer = null;
let generatedLinksTimer = null;
let historyRefreshTimer = null;
let activeHistoryCategory = "valid";
let generatedLinksByCategory = { valid: [], expired: [] };
const state = {
  busy: false,
  latestChecked: false,
  statusChecking: false,
  ytUpdateAvailable: null,
  denoUpdateAvailable: null,
  ytHasVersions: false,
  denoHasVersions: false
};

const EXTENSION_CHANGELOG_URL = "https://raw.githubusercontent.com/N0A-vrc/VRChat-YouTube-Link-Generator/main/CHANGELOG.md";
const EXTENSION_BOOTH_URL = "https://n0a-tools.booth.pm/items/9384757";
let extensionUpdateAvailable = null;

function compareVersions(a, b) {
  const aa = String(a).split(".").map((part) => Number.parseInt(part, 10) || 0);
  const bb = String(b).split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(aa.length, bb.length); i += 1) {
    const diff = (aa[i] || 0) - (bb[i] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

function extractLatestChangelog(markdown) {
  const headings = [...markdown.matchAll(/^##\s+\[([^\]]+)\](?:\s+-[^\r\n]*)?\s*$/gm)];
  if (!headings.length) return null;
  const first = headings[0];
  const contentStart = first.index + first[0].length;
  const contentEnd = headings[1] ? headings[1].index : markdown.length;
  return { version: first[1].trim(), notes: markdown.slice(contentStart, contentEnd).trim() };
}

function appendChangelogInline(parent, text) {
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

function renderChangelogMarkdown(container, markdown, titleText = '') {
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
      appendChangelogInline(p, line);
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
      appendChangelogInline(h, heading[2]);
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
      appendChangelogInline(li, (bullet || numbered)[1]);
      list.append(li);
      continue;
    }
    closeList();
    paragraph.push(trimmed);
  }
  flushParagraph();
}

function selectUpdateCategory(category) {
  const showExtension = category === "extension";
  const toolTab = $("toolUpdateTab");
  const extensionTab = $("extensionUpdateTab");
  const toolPanel = $("toolUpdateCategory");
  const extensionPanel = $("extensionUpdateCategory");
  toolTab.classList.toggle("active", !showExtension);
  extensionTab.classList.toggle("active", showExtension);
  toolTab.setAttribute("aria-selected", String(!showExtension));
  extensionTab.setAttribute("aria-selected", String(showExtension));
  toolPanel.hidden = showExtension;
  extensionPanel.hidden = !showExtension;
}

$("toolUpdateTab").addEventListener("click", () => selectUpdateCategory("tool"));
$("extensionUpdateTab").addEventListener("click", () => selectUpdateCategory("extension"));

async function checkExtensionUpdate(showErrors = false) {
  const button = $("extensionCheckButton");
  const badge = $("extensionUpdateBadge");
  const currentVersion = chrome.runtime.getManifest().version;
  $("extensionCurrentVersion").textContent = `v${currentVersion}`;
  button.disabled = true;
  button.textContent = "確認中です...";
  button.classList.remove("has-update");
  badge.textContent = "確認中";
  badge.className = "badge pending";
  $("extensionLatestVersion").textContent = "取得中...";
  $("extensionChangelog").classList.add("hidden");
  $("extensionUpdateNotice").hidden = true;
  $("extensionBoothButton").hidden = true;
  try {
    const response = await fetch(`${EXTENSION_CHANGELOG_URL}?t=${Date.now()}`, { cache: "no-store" });
    if (!response.ok) throw new Error(`GitHubから更新履歴を取得できませんでした (HTTP ${response.status})`);
    const markdown = await response.text();
    const latest = extractLatestChangelog(markdown);
    if (!latest || !/^\d+(?:\.\d+){1,3}$/.test(latest.version)) throw new Error("CHANGELOG.mdから最新バージョンを読み取れませんでした");
    $("extensionLatestVersion").textContent = `v${latest.version}`;
    const versionComparison = compareVersions(latest.version, currentVersion);
    extensionUpdateAvailable = versionComparison > 0;
    if (extensionUpdateAvailable) {
      selectUpdateCategory("extension");
      badge.textContent = "更新あり";
      badge.className = "badge pending";
      button.classList.add("has-update");
      const panel = $("extensionChangelog");
      renderChangelogMarkdown(panel, latest.notes || "更新内容の記載はありません", `v${latest.version} の更新内容`);
      panel.classList.remove("hidden");
      $("extensionUpdateNotice").hidden = false;
      $("extensionBoothButton").hidden = false;
    } else if (versionComparison === 0) {
      // Keep the currently selected category. When the user manually checks
      // from the extension tab, the "最新版" result must remain visible there.
      badge.textContent = "最新版";
      badge.className = "badge good";
      button.classList.remove("has-update");
    } else {
      // Do not switch to the tool category when GitHub's changelog is behind.
      badge.textContent = "GitHub側が古い";
      badge.className = "badge pending";
      button.classList.remove("has-update");
    }
    return { ok: true, updateAvailable: extensionUpdateAvailable, latestVersion: latest.version };
  } catch (error) {
    extensionUpdateAvailable = null;
    $("extensionLatestVersion").textContent = "取得できません";
    badge.textContent = "確認失敗";
    badge.className = "badge bad";
    if (showErrors) showMessage(error.message || "拡張機能の更新確認に失敗しました", "error");
    return { ok: false, error: error.message };
  } finally {
    button.disabled = false;
    button.textContent = "拡張機能の更新を確認";
  }
}

$("extensionCheckButton").addEventListener("click", () => checkExtensionUpdate(true));
$("extensionBoothButton").addEventListener("click", () => chrome.tabs.create({ url: EXTENSION_BOOTH_URL }));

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
  updateResultActions();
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

function updateResultActions() {
  const actions = $("resultActions");
  const hasCurrent = Boolean(currentDirectUrl);
  actions.classList.toggle("hidden", !hasCurrent);
  $("regenButton").disabled = state.busy || !currentVideoUrl;
  $("copyButton").classList.toggle("hidden", currentExpired);
  $("copyButton").disabled = state.busy || !hasCurrent || currentExpired;
  $("deleteButton").classList.toggle("hidden", !currentExpired);
  $("deleteButton").disabled = state.busy || !currentExpired;
}

function getExpiryMs(directUrl) {
  try {
    const value = new URL(directUrl).searchParams.get("expire");
    if (value && /^\d+$/.test(value)) {
      const seconds = Number(value);
      if (Number.isSafeInteger(seconds) && seconds > 0) return seconds * 1000;
    }
  } catch (_) {
    // Ignore malformed URLs.
  }
  return null;
}

function showExpiryInfo(directUrl) {
  const panel = $("expiryInfo");
  if (expiryTimer !== null) {
    clearInterval(expiryTimer);
    expiryTimer = null;
  }
  panel.replaceChildren();
  panel.classList.remove("hidden");
  const deadline = getExpiryMs(directUrl);
  currentExpired = Number.isFinite(deadline) && deadline <= Date.now();

  if (!Number.isFinite(deadline) || deadline <= 0 || !Number.isFinite(new Date(deadline).getTime())) {
    panel.textContent = "有効期限を取得できませんでした";
    updateResultActions();
    return;
  }

  const parts = new Intl.DateTimeFormat("ja-JP-u-ca-gregory", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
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
      currentExpired = true;
      $("resultState").textContent = "期限切れ";
      remainingLabel.textContent = "有効期限が切れました";
      updateResultActions();
      if (expiryTimer !== null) {
        clearInterval(expiryTimer);
        expiryTimer = null;
      }
      return;
    }
    currentExpired = false;
    const remainingMinutes = Math.ceil(remainingSeconds / 60);
    const hours = Math.floor(remainingMinutes / 60);
    const minutes = remainingMinutes % 60;
    const duration = remainingSeconds < 60 ? "1分未満" : hours > 0
      ? `${hours}時間${minutes > 0 ? `${minutes}分` : ""}` : `${minutes}分`;
    remainingLabel.textContent = `残り時間：約${duration}`;
    updateResultActions();
  };

  updateRemaining();
  if (deadline > Date.now()) expiryTimer = setInterval(updateRemaining, 10_000);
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
    const shortsMatch = url.pathname.match(/^\/shorts\/([A-Za-z0-9_-]+)/);
    if (shortsMatch && ["youtube.com", "www.youtube.com", "m.youtube.com"].includes(url.hostname)) {
      return `https://www.youtube.com/shorts/${encodeURIComponent(shortsMatch[1])}`;
    }
    url.searchParams.delete("list");
    url.searchParams.delete("index");
    url.searchParams.delete("t");
    url.searchParams.delete("start_radio");
    url.searchParams.delete("rv");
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

function storageGet(keys) {
  return new Promise((resolve) => chrome.storage.local.get(keys, (data) => resolve(data || {})));
}

function storageSet(values) {
  return new Promise((resolve) => chrome.storage.local.set(values, resolve));
}

function normalizeHistoryEntry(entry) {
  if (!entry || typeof entry !== "object") return null;
  const directUrl = entry.directUrl || entry.direct_url || "";
  try { if (new URL(directUrl).protocol !== "https:") return null; } catch (_) { return null; }
  const videoUrl = entry.videoUrl || entry.video_url || "";
  const createdAtMs = Number(entry.createdAtMs || entry.created_at_ms || Date.now());
  const expiryCandidate = entry.expiresAtMs ?? entry.expires_at_ms ?? getExpiryMs(directUrl);
  const expiresAtMs = expiryCandidate !== null && expiryCandidate !== undefined && Number.isFinite(Number(expiryCandidate)) && Number(expiryCandidate) > 0 ? Number(expiryCandidate) : null;
  return {
    id: entry.id || directUrl,
    videoUrl,
    title: String(entry.title || videoUrl || "YouTube動画").slice(0, 500),
    directUrl,
    createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : Date.now(),
    expiresAtMs
  };
}

async function getHistorySettings() {
  const data = await storageGet([HISTORY_LIMIT_KEY, HISTORY_ARCHIVE_KEY, HISTORY_HIDDEN_KEY]);
  const limit = HISTORY_LIMITS.includes(Number(data[HISTORY_LIMIT_KEY])) ? Number(data[HISTORY_LIMIT_KEY]) : 20;
  const archive = Array.isArray(data[HISTORY_ARCHIVE_KEY]) ? data[HISTORY_ARCHIVE_KEY] : [];
  const hidden = Array.isArray(data[HISTORY_HIDDEN_KEY]) ? data[HISTORY_HIDDEN_KEY] : [];
  return { limit, archive, hidden };
}

async function saveHistory(entries, hidden) {
  await storageSet({
    [HISTORY_ARCHIVE_KEY]: entries,
    [HISTORY_HIDDEN_KEY]: [...new Set(hidden)].slice(-500)
  });
}

async function migrateLegacySavedLinks() {
  const data = await storageGet(LEGACY_SAVED_LINKS_KEY);
  const legacy = Array.isArray(data[LEGACY_SAVED_LINKS_KEY]) ? data[LEGACY_SAVED_LINKS_KEY] : [];
  if (legacy.length === 0) return;
  const settings = await getHistorySettings();
  const hidden = new Set(settings.hidden);
  const byUrl = new Map(settings.archive.map((entry) => [entry.directUrl, entry]));
  for (const raw of legacy) {
    const entry = normalizeHistoryEntry(raw);
    if (entry && !hidden.has(entry.directUrl)) byUrl.set(entry.directUrl, entry);
  }
  const merged = [...byUrl.values()].sort((a, b) => b.createdAtMs - a.createdAtMs);
  const overflow = merged.slice(settings.limit);
  overflow.forEach((entry) => hidden.add(entry.directUrl));
  await saveHistory(merged.slice(0, settings.limit), [...hidden]);
  await new Promise((resolve) => chrome.storage.local.remove(LEGACY_SAVED_LINKS_KEY, resolve));
}

async function mergeHistoryEntries(incoming) {
  // TXT is the sole source of truth. Local storage is metadata only and can
  // enrich matching TXT records, but cannot add or restore missing records.
  const settings = await getHistorySettings();
  const metadataByUrl = new Map(settings.archive.map((raw) => {
    const entry = normalizeHistoryEntry(raw);
    return entry ? [entry.directUrl, entry] : ["", null];
  }).filter(([url, entry]) => url && entry));
  return (Array.isArray(incoming) ? incoming : [])
    .map((raw) => {
      const entry = normalizeHistoryEntry(raw);
      if (!entry) return null;
      const metadata = metadataByUrl.get(entry.directUrl) || {};
      return normalizeHistoryEntry({ ...metadata, ...entry,
        title: entry.title || metadata.title,
        videoUrl: entry.videoUrl || metadata.videoUrl
      });
    })
    .filter(Boolean)
    .sort((a, b) => b.createdAtMs - a.createdAtMs)
    .slice(0, settings.limit);
}

async function addHistoryEntry(entry) {
  const normalized = normalizeHistoryEntry(entry);
  if (!normalized) return;
  const settings = await getHistorySettings();
  const hidden = new Set(settings.hidden);
  hidden.delete(normalized.directUrl);
  const byUrl = new Map(settings.archive.map((item) => [item.directUrl, item]));
  byUrl.set(normalized.directUrl, normalized);
  const sorted = [...byUrl.values()].map(normalizeHistoryEntry).filter(Boolean)
    .sort((a, b) => b.createdAtMs - a.createdAtMs);
  const overflow = sorted.slice(settings.limit);
  overflow.forEach((item) => hidden.add(item.directUrl));
  await saveHistory(sorted.slice(0, settings.limit), [...hidden]);
}

async function replaceHistoryEntry(oldDirectUrl, entry) {
  const normalized = normalizeHistoryEntry(entry);
  if (!normalized) return;
  const settings = await getHistorySettings();
  const hidden = new Set(settings.hidden);
  const byUrl = new Map();
  for (const raw of settings.archive) {
    const current = normalizeHistoryEntry(raw);
    if (!current || current.directUrl === oldDirectUrl || current.directUrl === normalized.directUrl || hidden.has(current.directUrl)) continue;
    byUrl.set(current.directUrl, current);
  }
  byUrl.set(normalized.directUrl, normalized);
  if (oldDirectUrl && oldDirectUrl !== normalized.directUrl) hidden.add(oldDirectUrl);
  hidden.delete(normalized.directUrl);
  const sorted = [...byUrl.values()].sort((a, b) => b.createdAtMs - a.createdAtMs);
  const overflow = sorted.slice(settings.limit);
  overflow.forEach((item) => hidden.add(item.directUrl));
  await saveHistory(sorted.slice(0, settings.limit), [...hidden]);
}

function renderGeneratedLinks(validEntries, expiredEntries = []) {
  generatedLinksByCategory = {
    valid: (Array.isArray(validEntries) ? validEntries : []).map(normalizeHistoryEntry).filter(Boolean),
    expired: (Array.isArray(expiredEntries) ? expiredEntries : []).map(normalizeHistoryEntry).filter(Boolean)
  };
  renderActiveGeneratedLinks();
}

function selectHistoryCategory(category) {
  activeHistoryCategory = category === "expired" ? "expired" : "valid";
  const showExpired = activeHistoryCategory === "expired";
  $("validLinksTab").classList.toggle("active", !showExpired);
  $("expiredLinksTab").classList.toggle("active", showExpired);
  $("validLinksTab").setAttribute("aria-selected", String(!showExpired));
  $("expiredLinksTab").setAttribute("aria-selected", String(showExpired));
  renderActiveGeneratedLinks();
}

function renderActiveGeneratedLinks() {
  const list = $("generatedLinksList");
  const count = $("generatedLinksCount");
  const validEntries = generatedLinksByCategory[activeHistoryCategory] || [];

  list.replaceChildren();
  count.textContent = `${validEntries.length}件`;
  if (validEntries.length === 0) {
    const empty = document.createElement("p");
    empty.className = "generated-links-empty";
    empty.textContent = activeHistoryCategory === "expired" ? "期限切れのリンクはありません" : "有効なリンクはありません";
    list.appendChild(empty);
    return;
  }

  for (const entry of validEntries) {
    const item = document.createElement("div");
    item.className = "generated-link-item";
    item.dataset.directUrl = entry.directUrl;
    item.setAttribute("role", "link");
    item.tabIndex = 0;
    item.setAttribute("aria-label", `${entry.title || entry.videoUrl || "YouTube動画"}を開く`);
    const openVideo = () => {
      if (entry.videoUrl) chrome.tabs.create({ url: entry.videoUrl });
    };
    // The whole history card opens the original YouTube video, except its action buttons.
    item.addEventListener("click", (event) => {
      if (!event.target.closest("button")) openVideo();
    });
    item.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.target.closest("button")) {
        event.preventDefault();
        openVideo();
      }
    });

    const thumbnail = document.createElement("div");
    thumbnail.className = "generated-link-thumbnail";
    const videoId = youtubeVideoId(entry.videoUrl);
    if (videoId) {
      const image = document.createElement("img");
      image.src = `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`;
      image.alt = "YouTube動画のサムネイル";
      image.loading = "lazy";
      image.addEventListener("error", () => {
        image.remove();
        thumbnail.textContent = "サムネイルなし";
      }, { once: true });
      thumbnail.appendChild(image);
    } else {
      thumbnail.textContent = "サムネイルなし";
    }

    const content = document.createElement("div");
    content.className = "generated-link-content";

    const title = document.createElement("span");
    title.className = "generated-link-title";
    title.textContent = entry.title || entry.videoUrl || "YouTube動画";

    // The TXT category is authoritative: expired entries are shown only in the expired list.
    const expired = activeHistoryCategory === "expired";
    const expiry = document.createElement("span");
    expiry.className = "generated-link-expiry";
    if (Number.isFinite(entry.expiresAtMs) && entry.expiresAtMs > 0) {
      expiry.dataset.expiresAt = String(entry.expiresAtMs);
    }

    const actions = document.createElement("div");
    actions.className = "generated-link-actions";

    const regen = document.createElement("button");
    regen.type = "button";
    regen.className = "generated-link-action generated-link-regen";
    regen.textContent = "再生成";
    regen.title = "この動画のリンクを再生成";
    regen.disabled = !entry.videoUrl;
    regen.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (entry.videoUrl) await generateLink(entry.videoUrl, true, entry.directUrl);
    });

    const copyOrDelete = document.createElement("button");
    copyOrDelete.type = "button";
    copyOrDelete.className = expired
      ? "generated-link-action generated-link-copy danger"
      : "generated-link-action generated-link-copy";
    copyOrDelete.textContent = expired ? "リストから削除" : "リンクをコピー";
    copyOrDelete.title = expired ? "期限切れの履歴をリストから削除" : "このリンクをコピー";
    copyOrDelete.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (expired) {
        await removeHistoryEntry(entry.directUrl);
        showMessage("期限切れの履歴をリストから削除しました", "success");
      } else {
        const copied = await copyTextAutomatically(entry.directUrl);
        showMessage(copied ? "履歴のリンクをコピーしました" : "コピーできませんでした", copied ? "success" : "error");
      }
    });
    actions.append(regen, copyOrDelete);

    content.append(title, expiry);
    if (entry.createdAtMs) {
      const date = new Date(entry.createdAtMs);
      if (Number.isFinite(date.getTime())) {
        const timestamp = document.createElement("span");
        timestamp.className = "generated-link-date";
        timestamp.textContent = new Intl.DateTimeFormat("ja-JP", {
          month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"
        }).format(date);
        content.appendChild(timestamp);
      }
    }
    content.appendChild(actions);
    item.append(thumbnail, content);
    list.appendChild(item);
  }
  updateGeneratedLinkTimes();
  if (generatedLinksTimer === null) generatedLinksTimer = setInterval(updateGeneratedLinkTimes, 10_000);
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
    element.classList.toggle("expired", remainingSeconds === 0);
    const remainingText = remainingSeconds === 0
      ? "有効期限が切れました"
      : `残り時間：約${remaining}`;
    element.textContent = `有効期限：${datePart("year")}/${datePart("month")}/${datePart("day")} ${datePart("hour")}:${datePart("minute")}（JST）\n${remainingText}`;
  });
}

async function removeHistoryEntry(directUrl) {
  if (!directUrl) return;
  // Remove the canonical AppData record as well as the extension-side archive.
  // Keep a hidden marker even when Native Messaging is unavailable so the old
  // record cannot immediately reappear from a later history refresh.
  const nativeResult = await sendNative({ action: "delete_generated_link", directUrl });
  const settings = await getHistorySettings();
  const wasCurrent = currentDirectUrl === directUrl;
  const hidden = new Set(settings.hidden);
  hidden.add(directUrl);
  const retained = settings.archive.filter((entry) => entry.directUrl !== directUrl);
  await saveHistory(retained, [...hidden]);
  if (wasCurrent) clearCurrentResult();
  await refreshGeneratedLinks();
  if (wasCurrent) clearCurrentResult();
  if (!nativeResult?.ok) {
    showMessage("表示上の履歴は削除しましたが、PC側の履歴ファイルは削除できませんでした。連携プログラムの状態を確認してください", "error");
  }
}

function clearCurrentResult() {
  currentDirectUrl = "";
  currentVideoUrl = "";
  currentExpired = false;
  if (expiryTimer !== null) clearInterval(expiryTimer);
  expiryTimer = null;
  $("expiryInfo").replaceChildren();
  $("expiryInfo").classList.add("hidden");
  $("resultState").textContent = "未生成";
  updateResultActions();
}

async function refreshGeneratedLinks() {
  const result = await sendNative({ action: "list_generated_links" });
  const nativeEntries = result.ok && Array.isArray(result.generatedLinks) ? result.generatedLinks : [];
  const nativeExpiredEntries = result.ok && Array.isArray(result.expiredGeneratedLinks) ? result.expiredGeneratedLinks : [];
  const entries = await mergeHistoryEntries(nativeEntries);
  const expiredEntries = await mergeHistoryEntries(nativeExpiredEntries);
  renderGeneratedLinks(entries, expiredEntries);
  if (!currentDirectUrl && entries.length > 0) {
    const latest = entries[0];
    currentDirectUrl = latest.directUrl;
    currentVideoUrl = latest.videoUrl || "";
    $("resultState").textContent = "保存済み";
    showExpiryInfo(currentDirectUrl);
    if (currentExpired) $("resultState").textContent = "期限切れ";
  }
  return entries;
}

async function updateHistoryLimit(value) {
  const limit = Number(value);
  if (!HISTORY_LIMITS.includes(limit)) return;
  const settings = await getHistorySettings();
  const hidden = new Set(settings.hidden);
  const entries = settings.archive.map(normalizeHistoryEntry).filter(Boolean)
    .sort((a, b) => b.createdAtMs - a.createdAtMs);
  entries.slice(limit).forEach((entry) => hidden.add(entry.directUrl));
  await storageSet({ [HISTORY_LIMIT_KEY]: limit });
  await saveHistory(entries.slice(0, limit), [...hidden]);
  $("historyLimitSelect").value = String(limit);
  await refreshGeneratedLinks();
  showMessage(`履歴の最大保存数を${limit}件に変更しました`, "success");
}

async function generateLink(value, force = false, replaceOldDirectUrl = "") {
  const url = normalizeYoutubeVideoUrl(String(value || "").trim());
  $("videoUrl").value = url;
  if (!url) {
    showMessage("YouTube動画URLを入力してください", "error");
    return;
  }
  setBusy(true, "生成中です...");
  showMessage("生成中です。インストール済みのyt-dlpとDenoで動画リンクを取得しています...", "");
  clearCurrentResult();
  currentVideoUrl = url;
  $("resultState").textContent = "生成中です...";

  const title = await activeVideoTitle(url);
  const result = await sendNative({
    action: "generate", url, title: title.slice(0, 500), force,
    ...(replaceOldDirectUrl ? { replaceDirectUrl: replaceOldDirectUrl } : {})
  });
  setBusy(false);
  if (result.ok && result.directUrl) {
    currentDirectUrl = result.directUrl;
    currentVideoUrl = url;
    const generatedEntry = {
      id: result.directUrl,
      videoUrl: url,
      title: title.slice(0, 500),
      directUrl: result.directUrl,
      createdAtMs: Date.now(),
      expiresAtMs: getExpiryMs(result.directUrl)
    };
    if (replaceOldDirectUrl) {
      await replaceHistoryEntry(replaceOldDirectUrl, generatedEntry);
    } else {
      await addHistoryEntry(generatedEntry);
    }
    await refreshGeneratedLinks();
    showExpiryInfo(result.directUrl);
    const copied = await copyTextAutomatically(result.directUrl);
    currentExpired = Number.isFinite(getExpiryMs(result.directUrl)) && getExpiryMs(result.directUrl) <= Date.now();
    $("resultState").textContent = currentExpired ? "期限切れ" : result.cached ? "キャッシュ再利用" : copied ? "生成完了・自動コピー済み" : "生成完了";
    updateResultActions();
    updateInstalledVersionLabels(result);
    const copyNote = copied ? "\n生成したリンクをクリップボードに自動コピーしました"
      : "\n自動コピーできませんでした。右側のボタンからコピーしてください";
    showMessage(`${result.cached ? "保存済みリンクを表示しました" : "生成しました！このリンクを動画プレイヤーの「LIVE(AVPro)」で再生してください"}${copyNote}`, "success");
  } else {
    clearCurrentResult();
    $("resultState").textContent = "生成失敗";
    showMessage(result.error || "リンクの生成に失敗しました", "error");
  }
}

$("generateButton").addEventListener("click", () => generateLink($("videoUrl").value, false));
$("regenButton").addEventListener("click", () => generateLink(currentVideoUrl, true));
$("copyButton").addEventListener("click", async () => {
  if (!currentDirectUrl || currentExpired) return;
  const copied = await copyTextAutomatically(currentDirectUrl);
  showMessage(copied ? "リンクをクリップボードにコピーしました" : "コピーできませんでした", copied ? "success" : "error");
});
$("deleteButton").addEventListener("click", async () => {
  if (!currentDirectUrl || !currentExpired) return;
  await removeHistoryEntry(currentDirectUrl);
  showMessage("期限切れのリンクを削除しました", "success");
});
$("historyLimitSelect").addEventListener("change", (event) => updateHistoryLimit(event.target.value));
$("validLinksTab").addEventListener("click", () => selectHistoryCategory("valid"));
$("expiredLinksTab").addEventListener("click", () => selectHistoryCategory("expired"));

(async () => {
  selectUpdateCategory("tool");
  refreshUpdateButtons();
  const settings = await getHistorySettings();
  $("historyLimitSelect").value = String(settings.limit);
  await refreshGeneratedLinks();
  if (historyRefreshTimer === null) {
    historyRefreshTimer = setInterval(() => {
      refreshGeneratedLinks().catch((error) => console.warn("履歴の定期更新に失敗しました", error));
    }, 15_000);
  }
  const url = await getActiveYoutubeUrl();
  if (url) $("videoUrl").value = url;
  updateResultActions();
  loadStatus(false);
  checkExtensionUpdate(false);
})();
