@echo off
chcp 65001 >nul
setlocal EnableExtensions
title VRChat YouTube Direct Link Generator - アンインストーラー

set "SCRIPT=%~dp0BuildAsset\uninstall.ps1"

echo.
echo VRChat YouTube Direct Link Generator - アンインストーラー
echo --------------------------------------------------

echo.
if not exist "%SCRIPT%" (
    echo エラー: BuildAsset\uninstall.ps1 が見つかりません。
    echo uninstall.bat を BuildAsset フォルダーと同じ場所に置いてください。
    echo.
    pause
    exit /b 1
)

echo Chrome / Edge の連携ホスト登録を解除しています...
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%"
set "RESULT=%ERRORLEVEL%"

echo.
if "%RESULT%"=="0" (
    echo アンインストール処理が完了しました。
) else (
    echo アンインストール処理でエラーが発生しました。終了コード: %RESULT%
)

echo.
echo ブラウザー拡張機能本体は、別途削除してください。
echo   Chrome: chrome://extensions
echo   Edge:   edge://extensions

echo.
echo アプリのデータは次の場所に残しています。
echo   %LOCALAPPDATA%\VRCYoutubeLinker
echo yt-dlp、Deno、更新確認キャッシュ、設定も削除したい場合のみ、
echo 上記フォルダーを手動で削除してください。
echo.
pause
exit /b %RESULT%
