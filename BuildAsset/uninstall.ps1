$ErrorActionPreference = "Stop"

$HostName = "com.noa.vrc_youtube_linker"
$RegistryPaths = @(
    "HKCU:\Software\Google\Chrome\NativeMessagingHosts",
    "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts"
)

try {
    foreach ($RegistryPath in $RegistryPaths) {
        $RegistrationPath = Join-Path -Path $RegistryPath -ChildPath $HostName
        if (Test-Path -LiteralPath $RegistrationPath) {
            Remove-Item -LiteralPath $RegistrationPath -Recurse -Force
        }
    }

    Write-Host ""
    Write-Host "Chrome / Edge の連携ホスト登録を解除しました。" -ForegroundColor Green

    $AppDataPath = Join-Path -Path $env:LOCALAPPDATA -ChildPath "VRCYoutubeLinker"
    Write-Host ""
    Write-Host "アプリのデータは次の場所に残しています。"
    Write-Host $AppDataPath
    Write-Host "yt-dlp、Deno、更新確認キャッシュ、設定も削除したい場合のみ、上記フォルダーを手動で削除してください。"

    exit 0
}
catch {
    Write-Host ""
    Write-Host "アンインストール中にエラーが発生しました。" -ForegroundColor Red
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
