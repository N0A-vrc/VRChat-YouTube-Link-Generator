use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::env;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use url::Url;

const YT_DLP_RELEASE_FEED: &str = "https://github.com/yt-dlp/yt-dlp/releases.atom";
const DENO_RELEASE_FEED: &str = "https://github.com/denoland/deno/releases.atom";
const UPDATE_CACHE_TTL_SECS: u64 = 30 * 60;
const UPDATE_CACHE_MAX_AGE_SECS: u64 = 24 * 60 * 60;
const MIN_DENO_VERSION: (u64, u64, u64) = (2, 3, 0);
const MAX_MESSAGE_SIZE: usize = 1024 * 1024;
const APP_DIR_NAME: &str = "VRCYoutubeLinker";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    action: String,
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    force: bool,
    #[serde(default)]
    generated_links: Vec<GeneratedLinkEntry>,
    #[serde(default)]
    direct_url: Option<String>,
    #[serde(default)]
    replace_direct_url: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct GeneratedLinkEntry {
    #[serde(default)]
    id: String,
    video_url: String,
    #[serde(default)]
    title: String,
    direct_url: String,
    #[serde(default)]
    created_at_ms: u64,
    #[serde(default)]
    expires_at_ms: Option<u64>,
}

#[derive(Debug)]
struct ReleaseInfo {
    version: String,
    executable_url: String,
    checksum_url: String,
}

#[derive(Debug)]
struct DenoReleaseInfo {
    version: String,
    archive_url: String,
    checksum_url: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ReleaseCache {
    checked_at_unix: u64,
    yt_dlp_tag: String,
    deno_tag: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateCheckFailure {
    failed_at_unix: u64,
    consecutive_failures: u32,
    #[serde(default)]
    cooldown_secs: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HostResponse {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    installed_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    latest_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    update_available: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    updated: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    direct_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    deno_installed_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    deno_latest_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    deno_update_available: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    deno_updated: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status_message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status_is_stale: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cached: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    generated_links: Option<Vec<GeneratedLinkEntry>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    expired_generated_links: Option<Vec<GeneratedLinkEntry>>,
}

impl HostResponse {
    fn error(message: impl Into<String>) -> Self {
        Self {
            ok: false,
            error: Some(message.into()),
            installed_version: None,
            latest_version: None,
            update_available: None,
            updated: None,
            direct_url: None,
            deno_installed_version: None,
            deno_latest_version: None,
            deno_update_available: None,
            deno_updated: None,
            status_message: None,
            status_is_stale: None,
            cached: None,
            generated_links: None,
            expired_generated_links: None,
        }
    }
}

fn app_dir() -> Result<PathBuf, String> {
    let base = env::var_os("LOCALAPPDATA")
        .or_else(|| env::var_os("APPDATA"))
        .ok_or_else(|| "Windowsのユーザーデータフォルダーを取得できません。".to_string())?;
    let path = PathBuf::from(base).join(APP_DIR_NAME);
    fs::create_dir_all(&path).map_err(|e| format!("アプリ用フォルダーを作成できません: {e}"))?;
    Ok(path)
}

fn yt_dlp_path() -> Result<PathBuf, String> {
    Ok(app_dir()?.join("yt-dlp.exe"))
}

fn http_client() -> Result<Client, String> {
    Client::builder()
        .user_agent("VRC-YouTube-Link-Generator/1.0 (yt-dlp updater)")
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|e| format!("HTTPクライアントを初期化できません: {e}"))
}

fn feed_http_client() -> Result<Client, String> {
    Client::builder()
        .user_agent("VRC-YouTube-Link-Generator/1.0 (manual release feed check)")
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(|error| format!("更新確認用HTTPクライアントを初期化できません: {error}"))
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn update_cache_path() -> Result<PathBuf, String> {
    Ok(app_dir()?.join("release-cache.json"))
}

fn generated_links_path() -> Result<PathBuf, String> {
    Ok(app_dir()?.join("generated-links.txt"))
}

fn expired_generated_links_path() -> Result<PathBuf, String> {
    Ok(app_dir()?.join("expired-generated-links.txt"))
}

fn read_link_entries(path: &Path, description: &str) -> Result<Vec<GeneratedLinkEntry>, String> {
    match fs::read_to_string(path) {
        Ok(contents) if contents.trim().is_empty() => Ok(Vec::new()),
        Ok(contents) => serde_json::from_str(&contents)
            .map_err(|error| format!("{description}を読み取れません: {error}")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(format!("{description}を開けません: {error}")),
    }
}

fn write_link_entries(path: &Path, entries: &[GeneratedLinkEntry], description: &str) -> Result<(), String> {
    let contents = serde_json::to_string_pretty(entries)
        .map_err(|error| format!("{description}を作成できません: {error}"))?;
    fs::write(path, format!("{contents}\n"))
        .map_err(|error| format!("{description}を保存できません: {error}"))
}

fn read_generated_links() -> Result<Vec<GeneratedLinkEntry>, String> {
    read_link_entries(&generated_links_path()?, "有効な生成リンクTXT")
}

fn write_generated_links(entries: &[GeneratedLinkEntry]) -> Result<(), String> {
    write_link_entries(&generated_links_path()?, entries, "有効な生成リンクTXT")
}

fn read_expired_generated_links() -> Result<Vec<GeneratedLinkEntry>, String> {
    read_link_entries(&expired_generated_links_path()?, "期限切れ生成リンクTXT")
}

fn write_expired_generated_links(entries: &[GeneratedLinkEntry]) -> Result<(), String> {
    write_link_entries(&expired_generated_links_path()?, entries, "期限切れ生成リンクTXT")
}

fn entry_expiry_ms(entry: &GeneratedLinkEntry) -> Option<u64> {
    entry.expires_at_ms.or_else(|| direct_url_expiry_ms(&entry.direct_url))
}

/// Move expired records out of generated-links.txt and into the dedicated
/// expired-generated-links.txt file. Write the destination first so a failure
/// cannot lose a record; repeated runs de-duplicate by direct URL.
fn migrate_expired_generated_links() -> Result<(Vec<GeneratedLinkEntry>, Vec<GeneratedLinkEntry>), String> {
    let mut active = read_generated_links()?;
    let mut expired = read_expired_generated_links()?;
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or_else(|_| unix_now().saturating_mul(1000));

    let mut still_active = Vec::with_capacity(active.len());
    let mut moved = Vec::new();
    let mut active_changed = false;
    for mut entry in active.drain(..) {
        let expiry = entry_expiry_ms(&entry);
        if let Some(expiry_ms) = expiry {
            if entry.expires_at_ms != Some(expiry_ms) {
                entry.expires_at_ms = Some(expiry_ms);
                active_changed = true;
            }
            if expiry_ms <= now_ms {
                moved.push(entry);
                active_changed = true;
                continue;
            }
        }
        still_active.push(entry);
    }

    if !moved.is_empty() {
        for entry in moved {
            if let Some(existing) = expired.iter_mut().find(|item| item.direct_url == entry.direct_url) {
                // Prefer the latest TXT metadata without creating duplicates.
                *existing = entry;
            } else {
                expired.push(entry);
            }
        }
        expired.sort_by(|a, b| b.created_at_ms.cmp(&a.created_at_ms));
        write_expired_generated_links(&expired)?;
    }

    if active_changed {
        write_generated_links(&still_active)?;
    }
    // Return the already-loaded snapshot so list requests do not read both
    // history files a second time.
    Ok((still_active, expired))
}

fn delete_generated_link(target: &str) -> Result<(), String> {
    if target.trim().is_empty() || target.len() > 8192 {
        return Err("削除対象のリンクが正しくありません".to_string());
    }
    let mut active = read_generated_links()?;
    let mut expired = read_expired_generated_links()?;
    let active_before = active.len();
    let expired_before = expired.len();
    active.retain(|entry| entry.direct_url != target);
    expired.retain(|entry| entry.direct_url != target);
    if active.len() != active_before {
        write_generated_links(&active)?;
    }
    if expired.len() != expired_before {
        write_expired_generated_links(&expired)?;
    }
    Ok(())
}

fn read_unexpired_links() -> Result<Vec<GeneratedLinkEntry>, String> {
    // Expired entries are moved to a separate TXT before requests are handled.
    read_generated_links()
}

fn youtube_video_id(value: &str) -> Option<String> {
    let parsed = Url::parse(value).ok()?;
    if parsed.host_str()? == "youtu.be" {
        return parsed.path_segments()?.next().filter(|id| !id.is_empty()).map(str::to_string);
    }
    if let Some(id) = parsed.query_pairs().find_map(|(key, value)| {
        if key == "v" && !value.is_empty() { Some(value.into_owned()) } else { None }
    }) {
        return Some(id);
    }
    let mut segments = parsed.path_segments()?;
    while let Some(segment) = segments.next() {
        if ["shorts", "live", "embed"].contains(&segment) {
            return segments.next().filter(|id| !id.is_empty()).map(str::to_string);
        }
    }
    None
}

fn find_cached_link(video_url: &str, entries: &[GeneratedLinkEntry]) -> Option<GeneratedLinkEntry> {
    let id = youtube_video_id(video_url)?;
    let now_ms = unix_now().saturating_mul(1000);
    entries.iter()
        .filter(|entry| entry.expires_at_ms.map(|expiry| expiry > now_ms).unwrap_or(true))
        .filter(|entry| youtube_video_id(&entry.video_url).as_deref() == Some(id.as_str()))
        .max_by_key(|entry| entry.created_at_ms)
        .cloned()
}

fn update_cached_link_metadata(video_url: &str, title: &str, direct_url: &str) -> Result<(), String> {
    let mut entries = read_generated_links()?;
    if let Some(entry) = entries.iter_mut().find(|entry| entry.direct_url == direct_url) {
        // A cached direct URL may be reused from a Shorts page even when the
        // older record was originally saved as /watch?v=. Refresh its source
        // URL and title so generated-links.txt keeps the latest video metadata.
        entry.video_url = video_url.to_string();
        if !title.trim().is_empty() {
            entry.title = title.chars().take(500).collect();
        }
        if entry.id.is_empty() {
            entry.id = format!("{}-{}", youtube_video_id(video_url).unwrap_or_default(), entry.created_at_ms);
        }
        write_generated_links(&entries)?;
    }
    Ok(())
}

fn direct_url_expiry_ms(direct_url: &str) -> Option<u64> {
    let parsed = Url::parse(direct_url).ok()?;
    let seconds = parsed.query_pairs().find_map(|(key, value)| {
        if key == "expire" { value.parse::<u64>().ok() } else { None }
    })?;
    seconds.checked_mul(1000)
}

fn default_video_title(video_url: &str) -> String {
    youtube_video_id(video_url).unwrap_or_else(|| video_url.to_string())
}

fn save_generated_link(video_url: &str, title: &str, direct_url: &str, replace_direct_url: Option<&str>) -> Result<GeneratedLinkEntry, String> {
    let mut entries = read_generated_links()?;
    let mut expired_entries = read_expired_generated_links()?;
    let created_at_ms = SystemTime::now().duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or_else(|_| unix_now().saturating_mul(1000));
    entries.retain(|entry| {
        entry.direct_url != direct_url
            && replace_direct_url.map(|old_url| entry.direct_url != old_url).unwrap_or(true)
    });
    let expired_before = expired_entries.len();
    expired_entries.retain(|entry| {
        entry.direct_url != direct_url
            && replace_direct_url.map(|old_url| entry.direct_url != old_url).unwrap_or(true)
    });
    if expired_entries.len() != expired_before {
        write_expired_generated_links(&expired_entries)?;
    }
    let entry = GeneratedLinkEntry {
        id: format!("{}-{created_at_ms}", youtube_video_id(video_url).unwrap_or_default()),
        video_url: video_url.to_string(),
        title: title.chars().take(500).collect(),
        direct_url: direct_url.to_string(),
        created_at_ms,
        expires_at_ms: direct_url_expiry_ms(direct_url),
    };
    entries.insert(0, entry.clone());
    write_generated_links(&entries)?;
    Ok(entry)
}

fn import_generated_links(imported: Vec<GeneratedLinkEntry>) -> Result<usize, String> {
    let mut entries = read_unexpired_links()?;
    let now_ms = unix_now().saturating_mul(1000);
    let mut added = 0;
    for mut entry in imported {
        let Ok(video_url) = validate_youtube_url(&entry.video_url) else { continue; };
        let Ok(direct_url) = Url::parse(&entry.direct_url) else { continue; };
        let expiry = entry.expires_at_ms.or_else(|| direct_url_expiry_ms(&entry.direct_url));
        if direct_url.scheme() != "https" || expiry.map(|value| value <= now_ms).unwrap_or(false) {
            continue;
        }
        if entries.iter().any(|existing| existing.direct_url == entry.direct_url) {
            continue;
        }
        entry.video_url = video_url;
        entry.title = entry.title.chars().take(500).collect();
        if entry.title.trim().is_empty() {
            entry.title = default_video_title(&entry.video_url);
        }
        entry.expires_at_ms = expiry;
        if entry.created_at_ms == 0 {
            entry.created_at_ms = now_ms;
        }
        if entry.id.is_empty() {
            entry.id = format!("{}-{}", youtube_video_id(&entry.video_url).unwrap_or_default(), entry.created_at_ms);
        }
        entries.push(entry);
        added += 1;
    }
    entries.sort_by(|a, b| b.created_at_ms.cmp(&a.created_at_ms));
    write_generated_links(&entries)?;
    Ok(added)
}

fn update_failure_path() -> Result<PathBuf, String> {
    Ok(app_dir()?.join("update-check-failure.json"))
}

fn read_update_failure() -> Option<UpdateCheckFailure> {
    let path = update_failure_path().ok()?;
    let bytes = fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn write_update_failure(state: &UpdateCheckFailure) {
    let Ok(path) = update_failure_path() else { return; };
    if let Ok(bytes) = serde_json::to_vec(state) {
        let _ = fs::write(path, bytes);
    }
}

fn update_failure_cooldown_secs(failures: u32, error: &str) -> u64 {
    // Exponential backoff: 1, 2, 4, 8, 16, then 30 minutes maximum.
    let exponent = failures.saturating_sub(1).min(5);
    let mut cooldown = (60_u64.saturating_mul(1_u64 << exponent)).min(30 * 60);

    // A server-side 403/429 should be treated more conservatively. Honor a
    // numeric Retry-After value when one is supplied, otherwise wait 15 min.
    if error.contains("HTTP 403") || error.contains("HTTP 429") {
        cooldown = cooldown.max(15 * 60);
        if let Some(value) = error.split("Retry-After:").nth(1) {
            if let Some(seconds) = value.split_whitespace().next().and_then(|part| part.parse::<u64>().ok()) {
                cooldown = cooldown.max(seconds);
            }
        }
    }
    cooldown
}

fn read_update_cache() -> Option<ReleaseCache> {
    let path = update_cache_path().ok()?;
    let bytes = fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn write_update_cache(cache: &ReleaseCache) -> Result<(), String> {
    let path = update_cache_path()?;
    let temporary = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(cache)
        .map_err(|error| format!("更新確認結果を保存できません: {error}"))?;
    fs::write(&temporary, bytes)
        .map_err(|error| format!("更新確認キャッシュを書き込めません: {error}"))?;
    if path.exists() {
        fs::remove_file(&path)
            .map_err(|error| format!("古い更新確認キャッシュを置き換えられません: {error}"))?;
    }
    fs::rename(&temporary, &path)
        .map_err(|error| format!("更新確認キャッシュを保存できません: {error}"))
}

fn cache_age_secs(cache: &ReleaseCache) -> u64 {
    unix_now().saturating_sub(cache.checked_at_unix)
}

fn xml_attribute_value(tag: &str, attribute: &str) -> Option<String> {
    let needle = format!("{attribute}=");
    let start = tag.find(&needle)? + needle.len();
    let rest = &tag[start..];
    let quote = rest.chars().next()?;
    if quote == '"' || quote == '\'' {
        let value = &rest[quote.len_utf8()..];
        let end = value.find(quote)?;
        Some(value[..end].replace("&amp;", "&"))
    } else {
        Some(rest.split_whitespace().next()?.trim_end_matches('/').to_string())
    }
}

fn is_stable_release_tag(tag: &str) -> bool {
    let version = tag.trim_start_matches('v');
    let parts: Vec<&str> = version.split('.').collect();
    (2..=3).contains(&parts.len())
        && parts.iter().all(|part| {
            !part.is_empty() && part.chars().all(|character| character.is_ascii_digit())
        })
}

fn parse_latest_tag_from_atom(xml: &str, repository: &str) -> Result<String, String> {
    let mut remaining = xml;
    while let Some(entry_start) = remaining.find("<entry") {
        let after_start = &remaining[entry_start..];
        let entry_end = match after_start.find("</entry>") {
            Some(index) => index,
            None => break,
        };
        let entry = &after_start[..entry_end];
        let mut links = entry;
        while let Some(link_start) = links.find("<link") {
            let after_link = &links[link_start..];
            let tag_end = match after_link.find('>') {
                Some(index) => index,
                None => break,
            };
            let link_tag = &after_link[..=tag_end];
            if let Some(href) = xml_attribute_value(link_tag, "href") {
                if href.contains("/releases/tag/") {
                    if let Ok(parsed) = Url::parse(&href) {
                        if let Some(tag) = parsed.path_segments().and_then(|mut parts| parts.next_back()) {
                            if is_stable_release_tag(tag) {
                                return Ok(tag.to_string());
                            }
                        }
                    }
                }
            }
            links = &after_link[tag_end + 1..];
        }
        remaining = &after_start[entry_end + "</entry>".len()..];
    }
    Err(format!("{repository} の公式Releasesフィードから安定版のタグを読み取れませんでした。"))
}

fn fetch_latest_tag(client: &Client, feed_url: &str, repository: &str) -> Result<String, String> {
    let response = client
        .get(feed_url)
        .header("Accept", "application/atom+xml, application/xml;q=0.9, */*;q=0.8")
        .send()
        .map_err(|error| format!("{repository} の公式Releasesフィードに接続できません: {error}"))?;

    let status = response.status();
    if !status.is_success() {
        let retry_after = response
            .headers()
            .get("retry-after")
            .and_then(|value| value.to_str().ok())
            .map(|value| format!(" Retry-After: {value}"))
            .unwrap_or_default();
        let detail = response.text().unwrap_or_default();
        let detail = detail.chars().take(240).collect::<String>();
        if status.as_u16() == 403 || status.as_u16() == 429 {
            return Err(format!(
                "{repository} の公式ReleasesフィードがHTTP {}を返しました。連続して確認せず、時間を空けてから再試行してください。{} {}",
                status.as_u16(), retry_after, detail
            ));
        }
        return Err(format!(
            "{repository} の公式ReleasesフィードがHTTP {}を返しました。{}",
            status.as_u16(), detail
        ));
    }

    let xml = response
        .text()
        .map_err(|error| format!("{repository} のReleasesフィードを読み取れません: {error}"))?;
    parse_latest_tag_from_atom(&xml, repository)
}

fn yt_release_from_tag(tag: &str) -> Result<ReleaseInfo, String> {
    if !is_stable_release_tag(tag) {
        return Err("yt-dlpのリリースタグ形式が不正です。".to_string());
    }
    let base = format!("https://github.com/yt-dlp/yt-dlp/releases/download/{tag}");
    Ok(ReleaseInfo {
        version: tag.trim_start_matches('v').to_string(),
        executable_url: format!("{base}/yt-dlp.exe"),
        checksum_url: format!("{base}/SHA2-256SUMS"),
    })
}

fn deno_release_from_tag(tag: &str) -> Result<DenoReleaseInfo, String> {
    if !is_stable_release_tag(tag) {
        return Err("Denoのリリースタグ形式が不正です。".to_string());
    }
    let archive_name = "deno-x86_64-pc-windows-msvc.zip";
    let base = format!("https://github.com/denoland/deno/releases/download/{tag}");
    Ok(DenoReleaseInfo {
        version: tag.trim_start_matches('v').to_string(),
        archive_url: format!("{base}/{archive_name}"),
        checksum_url: format!("{base}/{archive_name}.sha256sum"),
    })
}

fn installed_version(path: &Path) -> Option<String> {
    if !path.is_file() {
        return None;
    }
    let output = Command::new(path)
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let version = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if version.is_empty() { None } else { Some(version) }
}

fn status_from_cache(
    cache: &ReleaseCache,
    status_message: String,
    is_stale: bool,
) -> Result<HostResponse, String> {
    let yt_release = yt_release_from_tag(&cache.yt_dlp_tag)?;
    let deno_release = deno_release_from_tag(&cache.deno_tag)?;

    let yt_path = yt_dlp_path()?;
    let yt_current = installed_version(&yt_path);
    let deno_path = app_dir()?.join("deno.exe");
    let deno_current = deno_installed_version(&deno_path);

    Ok(HostResponse {
        ok: true,
        error: None,
        installed_version: yt_current.clone(),
        latest_version: Some(yt_release.version.clone()),
        update_available: if is_stale {
            None
        } else {
            Some(yt_current.as_deref() != Some(yt_release.version.as_str()))
        },
        updated: Some(false),
        direct_url: None,
        deno_installed_version: deno_current.clone(),
        deno_latest_version: Some(deno_release.version.clone()),
        deno_update_available: if is_stale {
            None
        } else {
            Some(deno_current.as_deref() != Some(deno_release.version.as_str()))
        },
        deno_updated: Some(false),
        status_message: Some(status_message),
        status_is_stale: Some(is_stale),
        cached: None,
        generated_links: None,
        expired_generated_links: None,
    })
}

fn get_status() -> Result<HostResponse, String> {
    let previous_cache = read_update_cache();

    // Reuse a recent successful release check for 30 minutes to prevent
    // repeated network requests from popup opens and YouTube page loads.
    if let Some(cache) = previous_cache.as_ref() {
        let age = cache_age_secs(cache);
        if age <= UPDATE_CACHE_TTL_SECS {
            let minutes = age / 60;
            return status_from_cache(
                cache,
                format!(
                    "直近の確認結果を使用しています（約{minutes}分前）。短時間の連続通信を避けるため、再確認結果をキャッシュしています。"
                ),
                false,
            );
        }
    }

    if let Some(failure) = read_update_failure() {
        let cooldown = if failure.cooldown_secs > 0 {
            failure.cooldown_secs
        } else {
            update_failure_cooldown_secs(failure.consecutive_failures, "")
        };
        let elapsed = unix_now().saturating_sub(failure.failed_at_unix);
        if elapsed < cooldown {
            let remaining = cooldown - elapsed;
            let message = format!(
                "前回の更新確認に失敗したため、連続アクセスを防ぐ待機時間中です。あと約{remaining}秒後に再確認してください。"
            );
            if let Some(cache) = previous_cache.as_ref() {
                let age_minutes = cache_age_secs(cache) / 60;
                return status_from_cache(
                    cache,
                    format!("{message} 前回確認した情報（約{age_minutes}分前）を参考表示しています。最新状態とは限らないため、更新ボタンは無効です。"),
                    true,
                );
            }
            return Err(message);
        }
    }

    let client = feed_http_client()?;
    let fetch_result = (|| -> Result<ReleaseCache, String> {
        // These public Atom feeds replace the GitHub REST API and avoid its
        // unauthenticated core-request quota.
        let yt_tag = fetch_latest_tag(&client, YT_DLP_RELEASE_FEED, "yt-dlp")?;
        let deno_tag = fetch_latest_tag(&client, DENO_RELEASE_FEED, "Deno")?;
        Ok(ReleaseCache {
            checked_at_unix: unix_now(),
            yt_dlp_tag: yt_tag,
            deno_tag,
        })
    })();

    match fetch_result {
        Ok(cache) => {
            // Persist the tag before enabling the update buttons, because the
            // update actions intentionally reuse this checked release tag.
            write_update_cache(&cache)?;
            if let Ok(path) = update_failure_path() {
                let _ = fs::remove_file(path);
            }
            status_from_cache(
                &cache,
                "GitHub公式Releasesフィードから最新版を確認しました（REST APIは使用していません）。".to_string(),
                false,
            )
        }
        Err(error) => {
            let previous_failures = read_update_failure()
                .map(|state| state.consecutive_failures)
                .unwrap_or(0);
            let consecutive_failures = previous_failures.saturating_add(1).min(10);
            write_update_failure(&UpdateCheckFailure {
                failed_at_unix: unix_now(),
                consecutive_failures,
                cooldown_secs: update_failure_cooldown_secs(consecutive_failures, &error),
            });
            if let Some(cache) = previous_cache.as_ref() {
                let age_minutes = cache_age_secs(cache) / 60;
                status_from_cache(
                    cache,
                    format!(
                        "最新確認に失敗したため、前回取得した情報（約{age_minutes}分前）を表示しています。これは最新状態とは限らないため、更新ボタンは無効にしています。\n詳細: {error}"
                    ),
                    true,
                )
            } else {
                Err(format!(
                    "最新版を確認できませんでした。GitHub REST APIは使用せず、公式Releasesフィードを利用しています。時間を空けて再試行してください。\n{error}"
                ))
            }
        }
    }
}

fn checksum_for_exe(text: &str) -> Result<String, String> {
    for line in text.lines() {
        let mut parts = line.split_whitespace();
        let hash = match parts.next() {
            Some(value) => value,
            None => continue,
        };
        let file_name = parts.next().unwrap_or("").trim_start_matches('*');
        if file_name == "yt-dlp.exe" && hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit()) {
            return Ok(hash.to_ascii_lowercase());
        }
    }
    Err("公式チェックサム一覧にyt-dlp.exeのSHA-256がありません。".to_string())
}

fn download_latest(client: &Client, release: &ReleaseInfo, destination: &Path) -> Result<(), String> {
    let checksum_text = client
        .get(&release.checksum_url)
        .send()
        .map_err(|e| format!("公式チェックサムを取得できません: {e}"))?
        .error_for_status()
        .map_err(|e| format!("公式チェックサムの取得に失敗しました: {e}"))?
        .text()
        .map_err(|e| format!("公式チェックサムを読み取れません: {e}"))?;
    let expected_hash = checksum_for_exe(&checksum_text)?;

    let temporary = destination.with_extension("exe.download");
    let mut response = client
        .get(&release.executable_url)
        .send()
        .map_err(|e| format!("yt-dlp.exeをダウンロードできません: {e}"))?
        .error_for_status()
        .map_err(|e| format!("yt-dlp.exeのダウンロードに失敗しました: {e}"))?;

    let mut file = File::create(&temporary)
        .map_err(|e| format!("一時ファイルを作成できません: {e}"))?;
    io::copy(&mut response, &mut file)
        .map_err(|e| format!("yt-dlp.exeの保存に失敗しました: {e}"))?;
    file.flush().map_err(|e| format!("一時ファイルを書き込めません: {e}"))?;
    drop(file);

    let bytes = fs::read(&temporary).map_err(|e| format!("ダウンロードファイルを検証できません: {e}"))?;
    let actual_hash = hex::encode(Sha256::digest(&bytes));
    if actual_hash != expected_hash {
        let _ = fs::remove_file(&temporary);
        return Err("yt-dlp.exeのSHA-256検証に失敗しました。ファイルは使用しません。".to_string());
    }

    let backup = destination.with_extension("exe.backup");
    let had_previous = destination.exists();
    if had_previous {
        let _ = fs::remove_file(&backup);
        fs::rename(destination, &backup)
            .map_err(|e| format!("旧yt-dlp.exeを退避できません: {e}"))?;
    }
    if let Err(error) = fs::rename(&temporary, destination) {
        if had_previous {
            let _ = fs::rename(&backup, destination);
        }
        let _ = fs::remove_file(&temporary);
        return Err(format!("新しいyt-dlp.exeを配置できません: {error}"));
    }
    let _ = fs::remove_file(backup);
    Ok(())
}

fn parse_version_tuple(version: &str) -> Option<(u64, u64, u64)> {
    let first = version.split_whitespace().last()?;
    let normalized = first.trim_start_matches('v');
    let core = normalized.split(['-', '+']).next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next().unwrap_or("0").parse().ok()?;
    let patch = parts.next().unwrap_or("0").parse().ok()?;
    Some((major, minor, patch))
}

fn deno_installed_version(path: &Path) -> Option<String> {
    if !path.is_file() {
        return None;
    }
    let output = Command::new(path)
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let first_line = String::from_utf8_lossy(&output.stdout)
        .lines()
        .next()?
        .trim()
        .to_string();
    let version = first_line.split_whitespace().nth(1)?.to_string();
    parse_version_tuple(&version)?;
    Some(version)
}

fn checksum_from_sum_file(text: &str, expected_file: &str) -> Result<String, String> {
    // Deno publishes checksums in different platform-specific formats.
    // Unix-like sidecars commonly use coreutils output:
    //   HASH  filename
    // Windows sidecars use PowerShell Get-FileHash output:
    //   Algorithm : SHA256
    //   Hash      : HASH
    //   Path      : C:\...\filename.zip
    // The Windows filename and hash are on separate lines, so associate the
    // Hash field with the Path field before accepting the checksum.
    let expected_lower = expected_file.to_ascii_lowercase();
    let lines: Vec<&str> = text
        .lines()
        .map(|line| line.trim().trim_start_matches('\u{feff}'))
        .filter(|line| !line.is_empty())
        .collect();

    let extract_hash = |value: &str| -> Option<String> {
        value
            .split(|character: char| !character.is_ascii_hexdigit())
            .find(|token| token.len() == 64 && token.chars().all(|c| c.is_ascii_hexdigit()))
            .map(|hash| hash.to_ascii_lowercase())
    };

    let mut hashes = std::collections::BTreeSet::new();

    // GNU/coreutils and BSD records put the filename and digest on one line.
    for line in &lines {
        if line.to_ascii_lowercase().contains(&expected_lower) {
            if let Some(hash) = extract_hash(line) {
                hashes.insert(hash);
            }
        }
    }

    // Windows Get-FileHash records put the digest on the Hash line and the
    // asset name on the Path line. Only accept the digest when that Path names
    // the exact archive being downloaded and the algorithm is SHA256.
    let has_algorithm_field = lines.iter().any(|line| {
        line.split_once(':')
            .map(|(key, _)| key.trim().eq_ignore_ascii_case("algorithm"))
            .unwrap_or(false)
    });
    let mut algorithm_is_sha256 = false;
    let mut pending_hash: Option<String> = None;
    for line in &lines {
        if let Some((key, value)) = line.split_once(':') {
            match key.trim().to_ascii_lowercase().as_str() {
                "algorithm" => {
                    algorithm_is_sha256 = value.trim().eq_ignore_ascii_case("sha256");
                }
                "hash" => {
                    pending_hash = extract_hash(value);
                }
                "path" => {
                    let path_matches = value.to_ascii_lowercase().contains(&expected_lower);
                    if path_matches && (algorithm_is_sha256 || !has_algorithm_field) {
                        if let Some(hash) = pending_hash.take() {
                            hashes.insert(hash);
                        }
                    }
                    // Reset the fields before a possible next PowerShell record.
                    algorithm_is_sha256 = false;
                    pending_hash = None;
                }
                _ => {}
            }
        }
    }

    if hashes.len() == 1 {
        return Ok(hashes.into_iter().next().expect("one checksum"));
    }
    if hashes.len() > 1 {
        return Err(format!(
            "Denoの公式チェックサムファイルに対象ファイルのSHA-256が複数あり、特定できませんでした。対象: {expected_file}。"
        ));
    }

    // Preserve support for a sidecar consisting of a single bare SHA-256 line.
    // Do not accept a lone hash from a multi-line file whose Path names another asset.
    let all_hashes: std::collections::BTreeSet<String> = lines
        .iter()
        .filter_map(|line| extract_hash(line))
        .collect();
    if lines.len() == 1
        && lines[0].len() == 64
        && lines[0].chars().all(|c| c.is_ascii_hexdigit())
        && all_hashes.len() == 1
    {
        return Ok(all_hashes.into_iter().next().expect("one checksum"));
    }

    Err(format!(
        "Denoの公式チェックサムファイルからSHA-256を読み取れませんでした。対象: {expected_file}。GNU形式、BSD形式、Windows PowerShell形式のいずれにも一致しません。"
    ))
}

fn download_deno(client: &Client, release: &DenoReleaseInfo, destination: &Path) -> Result<(), String> {
    // Read the official checksum sidecar directly from the release. No GitHub
    // REST API metadata request is needed to discover the checksum URL.
    let checksum_text = client
        .get(&release.checksum_url)
        .send()
        .map_err(|e| format!("Denoの公式チェックサムを取得できません: {e}"))?
        .error_for_status()
        .map_err(|e| format!("Denoのチェックサム取得に失敗しました: {e}"))?
        .text()
        .map_err(|e| format!("Denoのチェックサムを読み取れません: {e}"))?;
    let expected_hash = checksum_from_sum_file(
        &checksum_text,
        "deno-x86_64-pc-windows-msvc.zip",
    )?;

    let archive_path = destination.with_file_name("deno.zip.download");
    let temporary_exe = destination.with_file_name("deno.download.exe");
    let mut response = client
        .get(&release.archive_url)
        .send()
        .map_err(|e| format!("Denoをダウンロードできません: {e}"))?
        .error_for_status()
        .map_err(|e| format!("Denoのダウンロードに失敗しました: {e}"))?;
    let mut archive_file = File::create(&archive_path)
        .map_err(|e| format!("Denoの一時ファイルを作成できません: {e}"))?;
    io::copy(&mut response, &mut archive_file)
        .map_err(|e| format!("Denoのアーカイブを保存できません: {e}"))?;
    archive_file.flush().map_err(|e| format!("Denoのアーカイブを書き込めません: {e}"))?;
    drop(archive_file);

    let archive_bytes = fs::read(&archive_path)
        .map_err(|e| format!("Denoのアーカイブを検証できません: {e}"))?;
    let actual_hash = hex::encode(Sha256::digest(&archive_bytes));
    if actual_hash != expected_hash {
        let _ = fs::remove_file(&archive_path);
        return Err("DenoのSHA-256検証に失敗しました。ファイルは使用しません。".to_string());
    }

    let extract_result = (|| -> Result<(), String> {
        let file = File::open(&archive_path)
            .map_err(|e| format!("DenoのZIPを開けません: {e}"))?;
        let mut archive = zip::ZipArchive::new(file)
            .map_err(|e| format!("DenoのZIPを読み取れません: {e}"))?;
        let mut entry = archive
            .by_name("deno.exe")
            .map_err(|e| format!("DenoのZIPにdeno.exeがありません: {e}"))?;
        let mut output = File::create(&temporary_exe)
            .map_err(|e| format!("Denoの実行ファイルを作成できません: {e}"))?;
        io::copy(&mut entry, &mut output)
            .map_err(|e| format!("Denoの実行ファイルを展開できません: {e}"))?;
        output.flush().map_err(|e| format!("Denoの実行ファイルを書き込めません: {e}"))?;
        Ok(())
    })();
    let _ = fs::remove_file(&archive_path);
    extract_result?;

    let downloaded_version = deno_installed_version(&temporary_exe)
        .ok_or_else(|| "ダウンロードしたDenoを起動できません。".to_string())?;
    if downloaded_version != release.version {
        let _ = fs::remove_file(&temporary_exe);
        return Err(format!(
            "Denoのバージョン検証に失敗しました（検出: {downloaded_version} / 最新: {}）。",
            release.version
        ));
    }

    let backup = destination.with_extension("exe.backup");
    let had_previous = destination.exists();
    if had_previous {
        let _ = fs::remove_file(&backup);
        fs::rename(destination, &backup)
            .map_err(|e| format!("旧Denoを退避できません: {e}"))?;
    }
    if let Err(error) = fs::rename(&temporary_exe, destination) {
        if had_previous {
            let _ = fs::rename(&backup, destination);
        }
        let _ = fs::remove_file(&temporary_exe);
        return Err(format!("新しいDenoを配置できません: {error}"));
    }
    let _ = fs::remove_file(backup);
    Ok(())
}

fn cached_release_for_update() -> Result<ReleaseCache, String> {
    let cache = read_update_cache().ok_or_else(|| {
        "先に拡張機能の「両方の最新版を確認」を押して、最新バージョンを確認してください。".to_string()
    })?;
    let age = cache_age_secs(&cache);
    if age > UPDATE_CACHE_MAX_AGE_SECS {
        return Err("最後の更新確認から24時間以上経過しています。安全のため、先に「両方の最新版を確認」を押してください。".to_string());
    }
    Ok(cache)
}

fn ensure_deno() -> Result<(PathBuf, String, String, bool), String> {
    let cache = cached_release_for_update()?;
    let release = deno_release_from_tag(&cache.deno_tag)?;
    let directory = app_dir()?;
    let path = directory.join("deno.exe");
    let current = deno_installed_version(&path);
    let current_is_supported = current
        .as_deref()
        .and_then(parse_version_tuple)
        .map(|version| version >= MIN_DENO_VERSION)
        .unwrap_or(false);
    let update_needed = !current_is_supported || current.as_deref() != Some(release.version.as_str());

    if update_needed {
        let client = http_client()?;
        download_deno(&client, &release, &path)?;
    }

    let verified = deno_installed_version(&path)
        .ok_or_else(|| "Denoのセットアップ後に実行バージョンを確認できませんでした。".to_string())?;
    let supported = parse_version_tuple(&verified)
        .map(|version| version >= MIN_DENO_VERSION)
        .unwrap_or(false);
    if !supported {
        return Err(format!("Deno {MIN_DENO_VERSION:?} 以上が必要です（検出: {verified}）。"));
    }
    Ok((path, verified, release.version, update_needed))
}

fn ensure_latest() -> Result<(String, String, bool), String> {
    let cache = cached_release_for_update()?;
    let release = yt_release_from_tag(&cache.yt_dlp_tag)?;
    let path = yt_dlp_path()?;
    let current = installed_version(&path);
    let update_needed = current.as_deref() != Some(release.version.as_str());
    if update_needed {
        let client = http_client()?;
        download_latest(&client, &release, &path)?;
    }
    let verified_version = installed_version(&path)
        .ok_or_else(|| "更新後のyt-dlpを起動できませんでした。".to_string())?;
    if verified_version.trim_start_matches('v') != release.version {
        return Err(format!(
            "yt-dlpのバージョン確認に失敗しました（検出: {verified_version} / 最新: {}）。",
            release.version
        ));
    }
    Ok((verified_version, release.version, update_needed))
}

fn validate_youtube_url(input: &str) -> Result<String, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("YouTube動画URLを入力してください。".to_string());
    }
    if trimmed.len() > 4096 || trimmed.contains('\n') || trimmed.contains('\r') {
        return Err("URLの形式が正しくありません。".to_string());
    }
    let parsed = Url::parse(trimmed).map_err(|_| "URLを読み取れません。https:// から始まるYouTube動画URLを入力してください。".to_string())?;
    if parsed.scheme() != "https" {
        return Err("安全のためHTTPSのYouTube動画URLのみ対応しています。".to_string());
    }
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let is_youtube_host = matches!(
        host.as_str(),
        "youtube.com" | "www.youtube.com" | "m.youtube.com" | "youtu.be" | "youtube-nocookie.com" | "www.youtube-nocookie.com"
    );
    if !is_youtube_host {
        return Err("YouTubeの動画URLを入力してください。".to_string());
    }
    let path = parsed.path();
    let is_video_url = if host == "youtu.be" {
        parsed.path_segments().and_then(|mut parts| parts.next()).map(|id| !id.is_empty()).unwrap_or(false)
    } else {
        (path == "/watch" && parsed.query_pairs().any(|(key, value)| key == "v" && !value.is_empty()))
            || ["/shorts/", "/live/", "/embed/"].iter().any(|prefix| path.starts_with(prefix))
    };
    if !is_video_url {
        return Err("YouTubeの動画ページURL（watch / shorts / live / youtu.be）を入力してください。".to_string());
    }
    Ok(parsed.to_string())
}

fn extract_direct_url(url: &str, deno_path: &Path) -> Result<String, String> {
    let executable = yt_dlp_path()?;
    let mut search_paths = vec![app_dir()?];
    if let Some(existing_path) = env::var_os("PATH") {
        search_paths.extend(env::split_paths(&existing_path));
    }
    let combined_path = env::join_paths(search_paths)
        .map_err(|e| format!("Denoの実行パスを設定できません: {e}"))?;

    // Select the best single-file format with both audio and video. Do not pin
    // the selection to H.264/AAC: availability differs by video and YouTube client.
    let output = Command::new(&executable)
        .args([
            "--no-playlist",
            "--no-progress",
            "--js-runtimes",
            "deno",
            "--format",
            "best",
            "--get-url",
            url,
        ])
        .env("PATH", combined_path)
        .env("DENO_INSTALL_ROOT", deno_path.parent().unwrap_or_else(|| Path::new(".")))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("yt-dlpを起動できません: {e}"))?;

    if !output.status.success() {
        let details = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let detail_chars: Vec<char> = details.chars().collect();
        let short = if detail_chars.len() > 1600 {
            format!("…{}", detail_chars[detail_chars.len() - 1600..].iter().collect::<String>())
        } else {
            details
        };
        if short.contains("Requested format is not available") {
            return Err(format!(
                "YouTubeから映像と音声を含む単一ストリームを取得できませんでした。\n\
                H.264/AACなどの形式を固定する指定は解除済みで、DenoによるYouTubeのJavaScript処理も有効にしています。\n\
                この動画で単一ストリームが提供されていない場合や、YouTube側のPO Token / SABR制限がある場合は、1本の直リンクを作成できません。\n\
                yt-dlpの詳細:\n{short}"
            ));
        }
        return Err(if short.is_empty() {
            "yt-dlpで動画URLを取得できませんでした。動画が公開されているか確認してください。".to_string()
        } else {
            format!("yt-dlpでリンクを生成できませんでした。\n{short}")
        });
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let direct_urls: Vec<&str> = stdout
        .lines()
        .map(str::trim)
        .filter(|line| line.starts_with("https://"))
        .collect();
    let direct = direct_urls
        .first()
        .copied()
        .ok_or_else(|| "yt-dlpから動画の直リンクが返されませんでした。".to_string())?;
    let direct_parsed = Url::parse(direct)
        .map_err(|_| "取得したURLの形式を確認できませんでした。".to_string())?;
    if direct_parsed.scheme() != "https" {
        return Err("HTTPSの直リンクを取得できませんでした。".to_string());
    }
    if direct_urls.len() > 1 {
        return Err("映像と音声が別々のURLで返されました。VRChat用の単一リンクにできる形式が見つかりません。".to_string());
    }
    Ok(direct.to_string())
}

fn is_shorts_url(url: &str) -> bool {
    Url::parse(url)
        .ok()
        .map(|parsed| parsed.path().starts_with("/shorts/"))
        .unwrap_or(false)
}

fn extract_video_title(url: &str, deno_path: &Path) -> Option<String> {
    let executable = yt_dlp_path().ok()?;
    let mut search_paths = vec![app_dir().ok()?];
    if let Some(existing_path) = env::var_os("PATH") {
        search_paths.extend(env::split_paths(&existing_path));
    }
    let combined_path = env::join_paths(search_paths).ok()?;

    // Ask yt-dlp for metadata for this exact URL. Browser tab titles and
    // Shorts DOM labels can briefly belong to the previously active Reel.
    let output = Command::new(executable)
        .args([
            "--no-playlist",
            "--no-progress",
            "--no-warnings",
            "--encoding",
            "utf-8",
            "--js-runtimes",
            "deno",
            "--get-title",
            url,
        ])
        .env("PATH", combined_path)
        .env("DENO_INSTALL_ROOT", deno_path.parent().unwrap_or_else(|| Path::new(".")))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .ok()?;

    if !output.status.success() {
        return None;
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let title = stdout
        .lines()
        .map(|line| line.trim().trim_start_matches('\u{feff}'))
        .find(|line| !line.is_empty() && !line.starts_with("WARNING:"))?;
    let normalized: String = title.chars().take(500).collect();
    if normalized.trim().is_empty() {
        None
    } else {
        Some(normalized)
    }
}

fn resolve_video_title(url: &str, requested_title: Option<&str>, deno_path: &Path) -> String {
    if let Some(title) = extract_video_title(url, deno_path) {
        return title;
    }

    // On Shorts, a stale tab/document title is worse than showing the video ID.
    // Only use the browser-provided fallback for non-Shorts URLs.
    if !is_shorts_url(url) {
        if let Some(title) = requested_title.map(str::trim).filter(|value| !value.is_empty()) {
            return title.chars().take(500).collect();
        }
    }
    default_video_title(url)
}

fn handle(request: Request) -> HostResponse {
    // A history list request uses the files loaded during expiry migration.
    // Other write/generation actions still migrate first, then continue with
    // their normal operation.
    let history_snapshot = if request.action == "list_generated_links" {
        match migrate_expired_generated_links() {
            Ok(snapshot) => Some(snapshot),
            Err(error) => return HostResponse::error(error),
        }
    } else {
        if matches!(request.action.as_str(), "delete_generated_link" | "import_generated_links" | "generate") {
            if let Err(error) = migrate_expired_generated_links() {
                return HostResponse::error(error);
            }
        }
        None
    };
    let result: Result<HostResponse, String> = match request.action.as_str() {
        "check_updates" => get_status(),
        "list_generated_links" => {
            if let Some((entries, expired_entries)) = history_snapshot {
                Ok(HostResponse {
                ok: true,
                error: None,
                installed_version: None,
                latest_version: None,
                update_available: None,
                updated: None,
                direct_url: None,
                deno_installed_version: None,
                deno_latest_version: None,
                deno_update_available: None,
                deno_updated: None,
                status_message: None,
                status_is_stale: None,
                cached: None,
                generated_links: Some(entries),
                expired_generated_links: Some(expired_entries),
                })
            } else {
                Err("履歴を読み込めませんでした".to_string())
            }
        },
        "delete_generated_link" => (|| {
            let target = request.direct_url.as_deref().ok_or_else(|| "削除対象のリンクが指定されていません".to_string())?;
            delete_generated_link(target)?;
            Ok(HostResponse {
                ok: true, error: None, installed_version: None, latest_version: None,
                update_available: None, updated: None, direct_url: None,
                deno_installed_version: None, deno_latest_version: None,
                deno_update_available: None, deno_updated: None, status_message: None,
                status_is_stale: None, cached: None, generated_links: None,
                expired_generated_links: None,
            })
        })(),
        "import_generated_links" => (|| {
            let imported = import_generated_links(request.generated_links.clone())?;
            Ok(HostResponse {
                ok: true,
                error: None,
                installed_version: None,
                latest_version: None,
                update_available: None,
                updated: None,
                direct_url: None,
                deno_installed_version: None,
                deno_latest_version: None,
                deno_update_available: None,
                deno_updated: None,
                status_message: Some(format!("{imported}件の保存済みリンクをAppDataへ移行しました。")),
                status_is_stale: None,
                cached: None,
                generated_links: None,
                expired_generated_links: None,
            })
        })(),
        "update" => (|| {
            // Use the release tag saved by the explicit manual check; do not
            // perform another release lookup while downloading the binary.
            let (installed, latest, updated) = ensure_latest()?;
            Ok(HostResponse {
                ok: true,
                error: None,
                installed_version: Some(installed),
                latest_version: Some(latest),
                update_available: Some(false),
                updated: Some(updated),
                direct_url: None,
                deno_installed_version: None,
                deno_latest_version: None,
                deno_update_available: None,
                deno_updated: None,
            status_message: None,
            status_is_stale: None,
            cached: None,
            generated_links: None,
                expired_generated_links: None,
            })
        })(),
        "update_deno" => (|| {
            // Use the release tag saved by the explicit manual check.
            let (_path, installed, latest, updated) = ensure_deno()?;
            Ok(HostResponse {
                ok: true,
                error: None,
                installed_version: None,
                latest_version: None,
                update_available: None,
                updated: None,
                direct_url: None,
                deno_installed_version: Some(installed),
                deno_latest_version: Some(latest),
                deno_update_available: Some(false),
                deno_updated: Some(updated),
            status_message: None,
            status_is_stale: None,
            cached: None,
            generated_links: None,
                expired_generated_links: None,
            })
        })(),
        "generate" => (|| {
            let input = validate_youtube_url(request.url.as_deref().unwrap_or(""))?;

            if !request.force {
                let entries = read_unexpired_links()?;
                if let Some(cached) = find_cached_link(&input, &entries) {
                    let deno_path = app_dir()?.join("deno.exe");
                    let cached_title = resolve_video_title(&input, request.title.as_deref(), &deno_path);
                    update_cached_link_metadata(&input, &cached_title, &cached.direct_url)?;
                    return Ok(HostResponse {
                        ok: true,
                        error: None,
                        installed_version: None,
                        latest_version: None,
                        update_available: None,
                        updated: None,
                        direct_url: Some(cached.direct_url),
                        deno_installed_version: None,
                        deno_latest_version: None,
                        deno_update_available: None,
                        deno_updated: None,
                        status_message: Some("同じ動画の有効な保存済みリンクを使用しました。".to_string()),
                        status_is_stale: None,
                        cached: Some(true),
                        generated_links: None,
                        expired_generated_links: None,
                    });
                }
            }

            // Generation deliberately uses the already-installed local binaries.
            // It does not query GitHub, check release versions, or auto-update.
            let yt_path = yt_dlp_path()?;
            let installed = installed_version(&yt_path).ok_or_else(|| {
                "yt-dlp.exeがまだインストールされていません。ポップアップの「両方の最新版を確認」を押し、yt-dlpの「最新版に更新する」から初回インストールしてください。".to_string()
            })?;

            let deno_path = app_dir()?.join("deno.exe");
            let deno_version = deno_installed_version(&deno_path).ok_or_else(|| {
                "Denoがまだインストールされていません。ポップアップの「両方の最新版を確認」を押し、Denoの「最新版に更新する」から初回インストールしてください。".to_string()
            })?;
            let deno_is_supported = parse_version_tuple(&deno_version)
                .map(|version| version >= MIN_DENO_VERSION)
                .unwrap_or(false);
            if !deno_is_supported {
                return Err(format!(
                    "Deno {MIN_DENO_VERSION:?} 以上が必要です（インストール済み: {deno_version}）。ポップアップからDenoを更新してください。"
                ));
            }

            let direct_url = extract_direct_url(&input, &deno_path)?;
            let title = resolve_video_title(&input, request.title.as_deref(), &deno_path);
            if let Some(old_url) = request.replace_direct_url.as_deref() {
                if old_url.trim().is_empty() || old_url.len() > 8192 {
                    return Err("置き換え対象のリンクが正しくありません".to_string());
                }
            }
            save_generated_link(&input, &title, &direct_url, request.replace_direct_url.as_deref())?;
            Ok(HostResponse {
                ok: true,
                error: None,
                installed_version: Some(installed),
                latest_version: None,
                update_available: None,
                updated: None,
                direct_url: Some(direct_url),
                deno_installed_version: Some(deno_version),
                deno_latest_version: None,
                deno_update_available: None,
                deno_updated: None,
                status_message: None,
                status_is_stale: None,
                cached: Some(false),
                generated_links: None,
                expired_generated_links: None,
            })
        })(),
        _ => Err("未対応の操作です。拡張機能を更新してください。".to_string()),
    };

    result.unwrap_or_else(HostResponse::error)
}

fn read_request() -> Result<Option<Request>, String> {
    let mut stdin = io::stdin().lock();
    let mut header = [0u8; 4];
    match stdin.read_exact(&mut header) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(error) => return Err(format!("メッセージ長を読み取れません: {error}")),
    }
    let length = u32::from_le_bytes(header) as usize;
    if length == 0 || length > MAX_MESSAGE_SIZE {
        return Err("Native Messagingのメッセージサイズが不正です。".to_string());
    }
    let mut body = vec![0u8; length];
    stdin.read_exact(&mut body).map_err(|e| format!("メッセージ本文を読み取れません: {e}"))?;
    serde_json::from_slice(&body).map(Some).map_err(|e| format!("リクエストJSONを読み取れません: {e}"))
}

fn write_response(response: &HostResponse) -> Result<(), String> {
    let body = serde_json::to_vec(response).map_err(|e| format!("応答JSONを作成できません: {e}"))?;
    if body.len() > MAX_MESSAGE_SIZE {
        return Err("応答が大きすぎます。".to_string());
    }
    let mut stdout = io::stdout().lock();
    stdout.write_all(&(body.len() as u32).to_le_bytes()).map_err(|e| format!("応答ヘッダーを書き込めません: {e}"))?;
    stdout.write_all(&body).map_err(|e| format!("応答本文を書き込めません: {e}"))?;
    stdout.flush().map_err(|e| format!("応答を送信できません: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod update_feed_tests {
    use super::*;

    #[test]
    fn atom_parser_skips_prerelease_and_reads_stable_release() {
        let feed = r#"<?xml version="1.0"?>
        <feed xmlns="http://www.w3.org/2005/Atom">
          <entry>
            <title>yt-dlp 2026.12.07-rc1</title>
            <link rel="alternate" type="text/html" href="https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.07-rc1" />
          </entry>
          <entry>
            <title>yt-dlp 2026.12.06</title>
            <link rel="alternate" type="text/html" href="https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.06" />
          </entry>
        </feed>"#;
        assert_eq!(parse_latest_tag_from_atom(feed, "yt-dlp").unwrap(), "2026.12.06");
    }

    #[test]
    fn deno_release_urls_use_official_checksum_sidecar() {
        let release = deno_release_from_tag("v2.9.9").unwrap();
        assert_eq!(release.version, "2.9.9");
        assert!(release.archive_url.ends_with("/v2.9.9/deno-x86_64-pc-windows-msvc.zip"));
        assert!(release.checksum_url.ends_with("/v2.9.9/deno-x86_64-pc-windows-msvc.zip.sha256sum"));
    }

    #[test]
    fn yt_dlp_release_urls_use_official_checksum_manifest() {
        let release = yt_release_from_tag("2026.12.06").unwrap();
        assert_eq!(release.version, "2026.12.06");
        assert!(release.executable_url.ends_with("/2026.12.06/yt-dlp.exe"));
        assert!(release.checksum_url.ends_with("/2026.12.06/SHA2-256SUMS"));
    }

    #[test]
    fn failure_backoff_increases_and_caps() {
        assert_eq!(update_failure_cooldown_secs(1, "network error"), 60);
        assert_eq!(update_failure_cooldown_secs(2, "network error"), 120);
        assert_eq!(update_failure_cooldown_secs(3, "network error"), 240);
        assert_eq!(update_failure_cooldown_secs(6, "network error"), 30 * 60);
        assert_eq!(update_failure_cooldown_secs(1, "HTTP 403"), 15 * 60);
        assert_eq!(update_failure_cooldown_secs(2, "HTTP 429 Retry-After: 1800"), 30 * 60);
    }

    #[test]
    fn deno_checksum_parser_accepts_bare_gnu_bsd_and_windows_powershell_formats() {
        let expected = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        let bare = format!("{expected}\n");
        assert_eq!(
            checksum_from_sum_file(&bare, "deno-x86_64-pc-windows-msvc.zip").unwrap(),
            expected
        );

        let gnu = format!("{expected}  deno-x86_64-pc-windows-msvc.zip\n");
        assert_eq!(
            checksum_from_sum_file(&gnu, "deno-x86_64-pc-windows-msvc.zip").unwrap(),
            expected
        );

        let bsd = format!("SHA256 (deno-x86_64-pc-windows-msvc.zip) = {expected}\n");
        assert_eq!(
            checksum_from_sum_file(&bsd, "deno-x86_64-pc-windows-msvc.zip").unwrap(),
            expected
        );

        // Windows Deno sidecar: PowerShell Get-FileHash's three-field output.
        let powershell = format!(
            "Algorithm : SHA256\nHash      : {}\nPath      : C:\\a\\deno\\deno\\target\\release\\deno-x86_64-pc-windows-msvc.zip\n",
            expected.to_ascii_uppercase()
        );
        assert_eq!(
            checksum_from_sum_file(&powershell, "deno-x86_64-pc-windows-msvc.zip").unwrap(),
            expected
        );
    }

    #[test]
    fn deno_checksum_parser_does_not_match_a_different_windows_asset() {
        let other = "Algorithm : SHA256\nHash : 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\nPath : C:\\a\\deno-x86_64-unknown-linux-gnu.zip\n";
        assert!(checksum_from_sum_file(other, "deno-x86_64-pc-windows-msvc.zip").is_err());
    }

    #[test]
    fn deno_checksum_parser_rejects_a_bare_hash_with_the_wrong_filename() {
        let wrong = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef  deno-x86_64-unknown-linux-gnu.zip";
        assert!(checksum_from_sum_file(wrong, "deno-x86_64-pc-windows-msvc.zip").is_err());
    }

}

fn main() {
    let response = match read_request() {
        Ok(Some(request)) => handle(request),
        Ok(None) => return,
        Err(error) => HostResponse::error(error),
    };
    if let Err(error) = write_response(&response) {
        // stderr is safe for diagnostics; stdout is reserved for the Native Messaging protocol.
        eprintln!("{error}");
    }
}
