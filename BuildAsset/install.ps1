$ErrorActionPreference = 'Stop'
$BuildAssetRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$PackageRoot = Split-Path -Parent $BuildAssetRoot
$NativeProject = Join-Path $BuildAssetRoot 'native_host'
$ExtensionPath = Join-Path $PackageRoot '拡張機能'
$ExtensionId = 'bfkdheilfpapbfjijeadggnfdfljnnna'
$HostName = 'com.noa.vrc_youtube_linker'
$InstallDir = Join-Path $env:LOCALAPPDATA 'VRCYoutubeLinker'
$HostExe = Join-Path $InstallDir 'vrc_youtube_host.exe'
$HostManifest = Join-Path $InstallDir "$HostName.json"
$BundledExe = Join-Path $NativeProject 'target\release\vrc_youtube_host.exe'

Write-Host ''
Write-Host 'VRChat YouTube Direct Link Generator - セットアップ' -ForegroundColor Cyan
Write-Host '----------------------------------------------------'

if (-not (Test-Path (Join-Path $ExtensionPath 'manifest.json'))) {
    throw "拡張機能フォルダーが見つかりません。ZIPを展開したフォルダー構成を確認してください: $ExtensionPath"
}
if (-not (Test-Path $NativeProject)) {
    throw "BuildAsset\native_host フォルダーが見つかりません: $NativeProject"
}

$IdFile = Join-Path $BuildAssetRoot 'EXTENSION_ID.txt'
if (Test-Path $IdFile) {
    $RecordedId = (Get-Content -LiteralPath $IdFile -Raw).Trim()
    if ($RecordedId -ne $ExtensionId) {
        throw "EXTENSION_ID.txt とインストーラー内の拡張機能IDが一致しません。"
    }
}

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

if (Test-Path $BundledExe) {
    if ((Get-Item -LiteralPath $BundledExe).Length -le 0) {
        throw '同梱された vrc_youtube_host.exe が空です。'
    }
    Write-Host '[1/3] 同梱済み Native Messaging Host を使用します...' -ForegroundColor Yellow
} else {
    if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
        throw 'ビルド済みEXEが見つからず、Rust/Cargoも見つかりません。BuildAsset\native_host\target\release\vrc_youtube_host.exe を含む配布ZIPを使用してください。'
    }
    Write-Host '[1/3] Native Messaging Host をビルドしています...' -ForegroundColor Yellow
    Push-Location $NativeProject
    try {
        cargo build --release
        if ($LASTEXITCODE -ne 0) { throw 'cargo build --release に失敗しました。' }
    } finally {
        Pop-Location
    }
    if (-not (Test-Path $BundledExe)) { throw 'ビルドした vrc_youtube_host.exe が見つかりません。' }
}

Copy-Item -LiteralPath $BundledExe -Destination $HostExe -Force

Write-Host '[2/3] Native Messaging Host の登録情報を作成しています...' -ForegroundColor Yellow
$ManifestObject = @{
    name = $HostName
    description = 'Local yt-dlp bridge for VRChat YouTube Direct Link Generator'
    path = $HostExe
    type = 'stdio'
    allowed_origins = @("chrome-extension://$ExtensionId/")
}
$ManifestJson = $ManifestObject | ConvertTo-Json -Depth 5
[System.IO.File]::WriteAllText($HostManifest, $ManifestJson, [System.Text.UTF8Encoding]::new($false))

Write-Host '[3/3] Chrome / Edge に連携ホストを登録しています...' -ForegroundColor Yellow
$RegistryPaths = @(
    'HKCU:\Software\Google\Chrome\NativeMessagingHosts',
    'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts'
)
foreach ($RegistryPath in $RegistryPaths) {
    New-Item -Path $RegistryPath -Force | Out-Null
    $HostKey = Join-Path $RegistryPath $HostName
    New-Item -Path $HostKey -Force | Out-Null
    Set-Item -Path $HostKey -Value $HostManifest
}

Write-Host ''
Write-Host 'Native Messaging Host のセットアップが完了しました。' -ForegroundColor Green
Write-Host "拡張機能ID: $ExtensionId"
Write-Host ''
Write-Host '最後に、ブラウザーへ拡張機能を読み込んでください。' -ForegroundColor Cyan
Write-Host 'Chrome: chrome://extensions'
Write-Host 'Edge:   edge://extensions'
Write-Host 'デベロッパーモードを有効にし、「パッケージ化されていない拡張機能を読み込む」から次のフォルダーを選択してください:'
Write-Host "  $ExtensionPath" -ForegroundColor Yellow
Write-Host ''
Write-Host 'その後、ブラウザーを完全に終了して再起動してください。'
Write-Host 'yt-dlp / Deno の導入状況と最新版は拡張機能で自動確認されます。未導入の場合は初回セットアップを実行してください。'
Write-Host ''
