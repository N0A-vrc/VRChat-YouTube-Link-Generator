# VRChat YouTube Link Generator

YouTubeの動画・Shortsから、VRChatで再生するための直リンクを生成するChrome / Edge向け拡張機能です。

YouTubeの動画ページに追加されるボタン、または拡張機能のポップアップから、VRChatで使用する動画リンクを簡単に生成できます。

## 主な機能

- YouTube動画の直リンク生成
- YouTube Shorts対応
- 動画ページから直接リンクを生成
- 拡張機能のポップアップからリンクを生成
- 生成したリンクのワンクリックコピー
- 直リンクの有効期限表示
- リンクの残り有効時間表示
- 生成したリンクの履歴保存（期限切れ後も保持）
- 履歴の最大保存数を10 / 15 / 20 / 30 / 40 / 50件から設定
- 有効なリンクと期限切れのリンクをカテゴリ別に表示
- 期限切れリンクを専用TXTへ移動して保持
- 生成済みリンクの再生成・ワンクリックコピー
- 有効なリンクの再利用
- yt-dlp / Denoの導入状況確認・自動セットアップ
- Chrome / Microsoft Edge対応

## スクリーンショット

<img width="402" height="598" alt="スクリーンショット 2026-12-14 121648" src="https://github.com/user-attachments/assets/72d02f4a-09e2-4184-b3e7-39876742c50d" />

<img width="1358" height="560" alt="スクリーンショット 2026-12-14 120650" src="https://github.com/user-attachments/assets/dc8fc10e-e010-4c90-902b-2b0b231a437e" />

## 動作環境

- OS：Windows 10 / 11（64bit）
- ブラウザー：Google Chrome / Microsoft Edge
- インターネット接続：必要

## ダウンロード

### インストール用ZIP

通常の利用には、BOOTHで配布しているインストール用ZIPをご利用ください

BOOTH：https://n0a-tools.booth.pm/items/9384757

## インストール方法

### 1. ZIPファイルのダウンロード

BOOTHからインストール用ZIPファイルをダウンロードしてください

### 2. ZIPファイルの展開

ダウンロードしたZIPファイルを右クリックし、「すべて展開」を選択してください

展開後、以下のような構成になっていることを確認してください

```text
VRChat-YouTube-Link-Generator-1.0.2/
├── install.bat
├── uninstall.bat
├── 拡張機能/
└── BuildAsset/
```

※実際の配布ZIPのフォルダー構成に合わせて確認してください

### 3. Native Messaging Hostのインストール

展開したフォルダー内の `install.bat` を実行してください

Native Messaging Hostがインストールされ、ブラウザーとの連携設定が行われます

### 4. ブラウザーへの拡張機能の追加

Chromeの場合：

1. `chrome://extensions` を開く
2. 右上の「デベロッパーモード」を有効にする
3. 「パッケージ化されていない拡張機能を読み込む」を選択
4. 展開したフォルダー内の「拡張機能」フォルダーを選択

Edgeの場合：

1. `edge://extensions` を開く
2. 「開発者モード」を有効にする
3. 「展開して読み込み」を選択
4. 展開したフォルダー内の「拡張機能」フォルダーを選択

追加後、Youtubeのサイトを再読込してください

**注意：** インストール後も「拡張機能」フォルダーを移動・削除しないでください

## 使い方

1. YouTubeで動画またはShortsを開く
2. 動画ページに追加されたボタン、または拡張機能のポップアップを開く
3. 必要に応じてyt-dlp / Denoの初回セットアップを実行
4. 「VRCリンクを生成」を押す
5. 生成完了後、「リンクをコピー」を押す

コピーしたリンクをVRChatの動画プレイヤーに貼り付けてください

※動画プレイヤーの`LIVE(AVPro)`での再生を推奨しています

## 生成したリンクの有効期限について

生成されたリンクには有効期限が設定される場合があります

本拡張機能では、取得できた有効期限を日本時間（JST）で表示し、残り時間も確認できます

生成したリンクは動画タイトル・動画URL・有効期限とともにローカルに保存されます

有効なリンクは `generated-links.txt` に保存されます。有効期限が切れると、次回の履歴確認時に `expired-generated-links.txt` へ移動し、期限切れのリンクのカテゴリに表示されます

期限切れのリンクは自動削除されません。履歴カードの削除ボタンから個別に削除できます

保存先は `%LOCALAPPDATA%\VRCYoutubeLinker` です

同じ動画の有効なリンクが保存されている場合は、再生成せずに再利用します

※YouTube側の仕様により、表示されている有効期限より早く再生できなくなる場合があります

## アンインストール方法

1. インストールフォルダー内の `uninstall.bat` を実行
2. Chrome / Edgeの拡張機能管理画面を開く
3. `VRChat YouTube Direct Link Generator` を削除
4. `Win + R` を押す
5. `%LOCALAPPDATA%\VRCYoutubeLinker` と入力して実行
6. 表示されたフォルダーを削除

## 開発者向け：ソースコードからのビルド

本プロジェクトのNative Messaging Hostは、Rustを使用してビルドできます。

### 必要な環境

- Windows 10 / 11（64bit）
- Rust（stable）
- Cargo
- Visual Studio Build Tools（C++ビルドツール・Windows SDKを含む）

### 1. Rustのインストール

Rustがインストールされていない場合は、公式サイトからRustをインストールしてください。

https://www.rust-lang.org/tools/install

### 2. ソースコードの取得

GitHubからソースコードをダウンロードするか、以下のコマンドでリポジトリをクローンしてください。

```powershell
git clone https://github.com/N0A-vrc/VRChat-YouTube-Link-Generator.git
```

### 3. ビルド

PowerShellを開き、プロジェクト内のNative Messaging Hostのフォルダーへ移動します。

```powershell
cd VRChat-YouTube-Link-Generator\BuildAsset\native_host
```

次のコマンドを実行してください。

```powershell
cargo build --release
```

### 4. ビルド結果

ビルドが正常に完了すると、以下の場所に実行ファイルが生成されます。

```text
BuildAsset/native_host/target/release/vrc_youtube_host.exe
```

### 補足

- Rustの依存関係はCargoによって自動的に取得されます
- 初回ビルド時は依存関係のダウンロードに時間がかかる場合があります
- 本プロジェクトのChrome / Edge拡張機能部分はJavaScriptで構成されており、Rustのビルド対象ではありません
- GitHubで公開しているソースコードには、ビルド済みEXEは含まれていません

Native Messaging Hostのビルドからインストール・ブラウザーへの登録まで行う場合は、プロジェクトのルートにある `install.bat` を実行してください

## 注意事項

- 本ソフトウェアは非公式のツールです
- YouTubeおよびVRChatの公式ソフトウェアではありません
- YouTube側の仕様変更により、正常に動作しなくなる場合があります
- 生成された直リンクには有効期限があります
- すべての動画が再生できることを保証するものではありません
- 利用する動画の著作権および各サービスの利用規約を遵守してください

## 開発について

本ソフトウェアは、N0A_vrc が企画・仕様設計を行い、OpenAI ChatGPTによるAIコード生成・開発支援を活用して制作したものです。

生成されたコードの調整や動作確認を行いながら開発しています

### Developer

N0A_vrc

X：@N0A_vrc

### AI Development Assistance
OpenAI ChatGPT

## 不具合報告・お問い合わせ

不具合や改善要望はXのDMや、BOOTHのショップにて報告してください。

X: https://x.com/N0A_vrc

BOOTH: https://n0a-tools.booth.pm/

## ライセンス

本ソフトウェアは独自利用許諾ライセンスで公開しています

ソースコードの閲覧および個人的な改造・利用は許可されています

ただし、著作権者の事前の許可なく、本ソフトウェアまたは改造版を公開・再配布・販売することは禁止されています

詳細は [LICENSE](LICENSE) を確認してください
