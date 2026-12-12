# Tenoa Apps 運用ガイド（アプリ追加・配布URL設定・多言語拡張）

## 1. 新しいアプリを 3 分で追加する手順

1. **アイコンを配置する**
   - `public/assets/apps/<新しいアプリID>/icon.png`（または `.svg` / `.webp`）を置きます。
   - スクリーンショットがある場合は同じフォルダへ配置し、JSON の `screenshots` に登録します。
2. **アプリ定義 JSON を作成する**
   - `src/data/apps/` にある既存ファイル（例：`clear-day-clock.json`）をコピーして `src/data/apps/<新しいアプリID>.json` を作ります。
   - `slug`、`packageId`、`icon`、`locales.ja`、`locales.en` などを書き換えます。
3. **ビルドまたは GitHub へ push する**
   - トップページ、詳細ページ、プライバシーポリシーページ、`/api/apps.json` がすべて自動生成されます。

---

## 2. Google Play ベータ版・APK 直接ダウンロード URL を設定する

各アプリの `src/data/apps/<app-id>.json` の `platforms.android` に URL を記入するだけで、ボタンが自動で有効化されます。

```json
"android": {
  "available": true,
  "minOs": "Android 8.0+",
  "playStoreUrl": "",
  "playBetaUrl": "https://play.google.com/apps/testing/jp.tenoa.cleardayclock",
  "playBetaGroupUrl": "https://groups.google.com/g/your-testers-group",
  "apkUrl": "https://github.com/<user>/<repo>/releases/download/cleardayclock-v1.0.0/clear-day-clock-v1.0.0.apk",
  "apkSha256": "ここにSHA-256ハッシュ（任意）",
  "status": "beta"
}
```

### APK の安全な置き場所（推奨：GitHub Releases）
- `.apk` ファイルは Git リポジトリ本体にはコミットせず、**GitHub の Releases 機能**へアップロードしてください。
- Windows PowerShell で SHA-256 を確認するコマンド：
  ```powershell
  Get-FileHash .\app-release.apk -Algorithm SHA256
  ```

### iPhone / iPad（PWA / TestFlight / App Store）を追加するとき
同じ JSON の `platforms.ios` を更新します。

```json
"ios": {
  "available": true,
  "minOs": "iOS 16+",
  "appStoreUrl": "",
  "testFlightUrl": "https://testflight.apple.com/join/XXXXXXXX",
  "pwaUrl": "https://...",
  "status": "pwa"
}
```

---

## 3. 世界中の言語を新しく追加する手順（例：スペイン語 `es`）

1. **`src/i18n/config.ts`** の `LOCALES` に `es` を追加します（アラビア語など右書き言語は `dir: 'rtl'` にするだけ）。
2. **`astro.config.mjs`** の `i18n.locales` に `'es'` を追加します。
3. **`src/i18n/messages/es.ts`** を `en.ts` からコピーして翻訳し、**`src/i18n/index.ts`** の `MESSAGE_MAP` に登録します。
4. アプリ個別の説明文は、`src/data/apps/*.json` の `locales` に `"es": { ... }` を追加すれば反映されます（未翻訳のアプリは自動で英語へフォールバックするため、段階的に翻訳できます）。

---

## 4. サイト共通情報（お問い合わせ・GitHub URL 等）の変更

`src/config/site.ts` の 1 ファイルを編集するだけで、全ページに反映されます。
