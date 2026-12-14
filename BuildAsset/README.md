# Native Messaging Host - source build notes

このフォルダーにはNative Messaging HostのRustソースコードとインストール用スクリプトが含まれます。GitHub用ソースコードZIPにはビルド済みEXEを含めていません。

## ビルド

Rust/CargoをインストールしたWindows環境で、プロジェクトのルートにある `install.bat` を実行してください。インストーラーが `cargo build --release` を実行し、Native Messaging Hostを配置・登録します。

手動でビルドする場合：

```powershell
cd BuildAsset\native_host
cargo build --release
```

## 構成

- `native_host/src/main.rs`：Native Messaging Hostのソースコード
- `native_host/Cargo.toml` / `Cargo.lock`：Rust依存関係
- `install.ps1`：ビルド・配置・Native Messaging登録
- `uninstall.ps1`：Native Messaging登録解除
