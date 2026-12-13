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

### iPhone / iPad 向け Webアプリ（PWA）を `tenoa-apps` 内に組み込む手順（複数アプリ対応）

Tenoa Apps では、複数の Webアプリ（PWA）を **`public/web/<slug>/`** に独立配置できる構成になっています。

1. **同期スクリプトで取り込む（初回追加・アップデート共通）**
   ```powershell
   node scripts/sync-web-app.mjs <slug> <Webアプリのソースフォルダ>
   # 例:
   node scripts/sync-web-app.mjs timecard-ocr C:\dev\TimecardOcr_web
   ```
   - `public/web/<slug>/` にクリーンコピーされます（`README.md` や `.git` は自動除外）。
   - 複数 PWA が同一ドメイン上で競合しないよう、`manifest.webmanifest` に `"id": "./"` を自動付与し、`sw.js` のキャッシュ削除範囲もそのアプリ専用プレフィックス（`CACHE_PREFIX`）に自動限定します。
   - **重要（将来作る Webアプリのルール）**：`localStorage` や `IndexedDB` のキー名にはアプリ固有のプレフィックス（例：`tc_`、`cdc_` 等）を付け、画像や JS のパスは必ず `./` の相対パスにしてください。
2. **アプリ定義 JSON（`src/data/apps/<slug>.json`）に相対パスを登録する**
   ```json
   "ios": {
     "available": true,
     "minOs": "iOS / iPadOS Safari・PCブラウザ",
     "pwaUrl": "web/<slug>/",
     "status": "pwa",
     "pwaNote": {
       "ja": "Safari の共有 →「ホーム画面に追加」でアプリのように使えます。",
       "en": "Tap Share → 'Add to Home Screen' in Safari for an app-like experience."
     }
   },
   "web": {
     "available": true,
     "url": "web/<slug>/"
   }
   ```
   - `"web/<slug>/"` と書くだけで、本番（`/tenoa-apps/web/<slug>/`）でもローカル確認（`/web/<slug>/`）でもリンクと `sitemap.xml` が自動解決されます。
   - 外部リポジトリや別ドメインでホストする場合は、そのまま `"https://..."` を記入すれば外部リンクとして動作します。

---

## 3. 世界中の言語を新しく追加する手順（例：スペイン語 `es`）

1. **`src/i18n/config.ts`** の `LOCALES` に `es` を追加します（アラビア語など右書き言語は `dir: 'rtl'` にするだけ）。
2. **`astro.config.mjs`** の `i18n.locales` に `'es'` を追加します。
3. **`src/i18n/messages/es.ts`** を `en.ts` からコピーして翻訳し、**`src/i18n/index.ts`** の `MESSAGE_MAP` に登録します。
4. アプリ個別の説明文は、`src/data/apps/*.json` の `locales` に `"es": { ... }` を追加すれば反映されます（未翻訳のアプリは自動で英語へフォールバックするため、段階的に翻訳できます）。

---

## 4. サイト共通情報（お問い合わせ・GitHub URL 等）の変更

`src/config/site.ts` の 1 ファイルを編集するだけで、全ページに反映されます。
