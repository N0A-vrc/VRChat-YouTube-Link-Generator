$ErrorActionPreference = 'Stop'

$BuildAssetRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$PackageRoot = Split-Path -Parent $BuildAssetRoot
$NativeProject = Join-Path $BuildAssetRoot 'native_host'
$ExtensionPath = Join-Path $PackageRoot '拡張機能'
$ExtensionId = 'bfkdheilfpapbfjijeadggnfdfljnnna'
$HostName = 'com.noa.vrc_youtube_linker'

if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    throw 'LOCALAPPDATA が取得できません。Windows のユーザー環境を確認してください。'
}

$InstallDir = Join-Path $env:LOCALAPPDATA 'VRCYoutubeLinker'
$HostExe = Join-Path $InstallDir 'vrc_youtube_host.exe'
$HostManifest = Join-Path $InstallDir "$HostName.json"
$BundledExe = Join-Path $NativeProject 'target\release\vrc_youtube_host.exe'

# 32bit PowerShell から実行された場合も、可能な限り Windows 標準の
# 64bit レジストリツールを使用します。
if ([Environment]::Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess) {
    $RegExe = Join-Path $env:WINDIR 'Sysnative\reg.exe'
} else {
    $RegExe = Join-Path $env:WINDIR 'System32\reg.exe'
}

if (-not (Test-Path -LiteralPath $RegExe -PathType Leaf)) {
    $RegCommand = Get-Command 'reg.exe' -ErrorAction Stop
    $RegExe = $RegCommand.Source
}

function Invoke-RegCommand {
    param(
        [Parameter(Mandatory = $true)]
        [string[]]$Arguments,

        [Parameter(Mandatory = $true)]
        [string]$FailureMessage
    )

    $CommandOutput = & $script:RegExe @Arguments 2>&1
    $CommandExitCode = $LASTEXITCODE

    if ($CommandExitCode -ne 0) {
        $Details = ($CommandOutput | Out-String).Trim()
        if (-not [string]::IsNullOrWhiteSpace($Details)) {
            throw "$FailureMessage`r`n$Details"
        }
        throw $FailureMessage
    }
}

function Register-NativeMessagingHost {
    param(
        [Parameter(Mandatory = $true)]
        [string]$BrowserName,

        [Parameter(Mandatory = $true)]
        [string]$RegistryBaseKey,

        [Parameter(Mandatory = $true)]
        [string]$RegistryBasePath
    )

    $HostRegistryKey = "$RegistryBaseKey\$HostName"
    $HostRegistryPath = Join-Path $RegistryBasePath $HostName

    Write-Host "  $BrowserName の NativeMessagingHosts キーを確認しています..."

    # NativeMessagingHosts キーの存在確認
    if (-not (Test-Path -LiteralPath $RegistryBasePath)) {
        Write-Host "  ${BrowserName}: NativeMessagingHosts キーがないため作成します..." -ForegroundColor Yellow
        Invoke-RegCommand `
            -Arguments @('add', $RegistryBaseKey, '/f') `
            -FailureMessage "$BrowserName の NativeMessagingHosts キーを作成できませんでした。"
    } else {
        Write-Host "  ${BrowserName}: NativeMessagingHosts キーを確認しました。" -ForegroundColor Green
    }

    # ホスト名のキーが既にある場合は既定値を更新し、ない場合は新規作成します。
    if (Test-Path -LiteralPath $HostRegistryPath) {
        Write-Host "  ${BrowserName}: 既存のホスト登録を更新します..."
    } else {
        Write-Host "  ${BrowserName}: ホスト登録キーを新規作成します..."
    }

    Invoke-RegCommand `
        -Arguments @('add', $HostRegistryKey, '/ve', '/t', 'REG_SZ', '/d', $HostManifest, '/f') `
        -FailureMessage "$BrowserName の Native Messaging Host をレジストリに登録できませんでした。"

    # 登録後、レジストリの既定値が manifest のフルパスになっているか確認します。
    try {
        $RegisteredKey = Get-Item -LiteralPath $HostRegistryPath -ErrorAction Stop
        $RegisteredManifest = [string]$RegisteredKey.GetValue('')
    } catch {
        throw "$BrowserName のレジストリ登録後の確認に失敗しました。詳細: $($_.Exception.Message)"
    }

    if ($RegisteredManifest -ne $HostManifest) {
        throw "$BrowserName のレジストリ登録値が一致しません。`r`n期待値: $HostManifest`r`n登録値: $RegisteredManifest"
    }

    Write-Host "  $BrowserName の登録が完了しました。" -ForegroundColor Green
}

Write-Host ''
Write-Host 'VRChat YouTube Direct Link Generator - セットアップ' -ForegroundColor Cyan
Write-Host '----------------------------------------------------'

if (-not (Test-Path -LiteralPath (Join-Path $ExtensionPath 'manifest.json') -PathType Leaf)) {
    throw "拡張機能フォルダーが見つかりません。ZIPを展開したフォルダー構成を確認してください: $ExtensionPath"
}
if (-not (Test-Path -LiteralPath $NativeProject -PathType Container)) {
    throw "BuildAsset\native_host フォルダーが見つかりません: $NativeProject"
}

$IdFile = Join-Path $BuildAssetRoot 'EXTENSION_ID.txt'
if (Test-Path -LiteralPath $IdFile -PathType Leaf) {
    $RecordedId = (Get-Content -LiteralPath $IdFile -Raw).Trim()
    if ($RecordedId -ne $ExtensionId) {
        throw 'EXTENSION_ID.txt とインストーラー内の拡張機能IDが一致しません。'
    }
}

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

$NativeSource = Join-Path $NativeProject 'src\main.rs'
$NeedsNativeBuild = -not (Test-Path -LiteralPath $BundledExe -PathType Leaf)
if (-not $NeedsNativeBuild -and (Test-Path -LiteralPath $NativeSource -PathType Leaf)) {
    $SourceTime = (Get-Item -LiteralPath $NativeSource).LastWriteTimeUtc
    $BinaryTime = (Get-Item -LiteralPath $BundledExe).LastWriteTimeUtc
    $NeedsNativeBuild = $SourceTime -gt $BinaryTime
}

if ($NeedsNativeBuild) {
    if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
        throw 'Native Messaging Hostのソースが更新されています。Rust/Cargoをインストールしてから再実行してください。BuildAsset\native_host で cargo build --release を実行する方法でもビルドできます。'
    }

    Write-Host '[1/3] 更新された Native Messaging Host をビルドしています...' -ForegroundColor Yellow
    Push-Location $NativeProject
    try {
        cargo build --release
        if ($LASTEXITCODE -ne 0) {
            throw 'cargo build --release に失敗しました。'
        }
    } finally {
        Pop-Location
    }
} else {
    Write-Host '[1/3] 同梱済み Native Messaging Host を使用します...' -ForegroundColor Yellow
}

if (-not (Test-Path -LiteralPath $BundledExe -PathType Leaf)) {
    throw 'vrc_youtube_host.exe が見つかりません。'
}
if ((Get-Item -LiteralPath $BundledExe).Length -le 0) {
    throw 'vrc_youtube_host.exe が空です。'
}

Copy-Item -LiteralPath $BundledExe -Destination $HostExe -Force
if (-not (Test-Path -LiteralPath $HostExe -PathType Leaf) -or (Get-Item -LiteralPath $HostExe).Length -le 0) {
    throw 'Native Messaging Host の EXE をインストール先へコピーできませんでした。'
}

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

if (-not (Test-Path -LiteralPath $HostManifest -PathType Leaf)) {
    throw 'Native Messaging Host の manifest.json を作成できませんでした。'
}

# manifest が正しい JSON として読み込めることも確認します。
try {
    $null = Get-Content -LiteralPath $HostManifest -Raw | ConvertFrom-Json -ErrorAction Stop
} catch {
    throw "Native Messaging Host の manifest.json が不正です。詳細: $($_.Exception.Message)"
}

Write-Host '[3/3] Chrome / Edge に連携ホストを登録しています...' -ForegroundColor Yellow

Register-NativeMessagingHost `
    -BrowserName 'Chrome' `
    -RegistryBaseKey 'HKCU\Software\Google\Chrome\NativeMessagingHosts' `
    -RegistryBasePath 'HKCU:\Software\Google\Chrome\NativeMessagingHosts'

Register-NativeMessagingHost `
    -BrowserName 'Edge' `
    -RegistryBaseKey 'HKCU\Software\Microsoft\Edge\NativeMessagingHosts' `
    -RegistryBasePath 'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts'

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
