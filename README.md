# Tenoa Apps — 公式アプリ配布ポータルサイト

Android（Google Play ベータ版／APK 直接ダウンロード）および iPhone・Web（PWA／ブラウザ連携／TestFlight）向けにアプリを配布できる、**Google Play 風・全世界多言語対応（i18n）の Astro 静的サイト**です。

## 特徴

- **GitHub Pages + GitHub Releases で維持費 0 円運用**
  - `main` ブランチへ push するだけで `.github/workflows/deploy.yml` が自動ビルド＆公開します。
  - サブパス（`https://<user>.github.io/<repo>/`）にも独自ドメインにも自動対応します。
- **全世界対応の多言語（i18n）土台**
  - 初期状態で **日本語 (`/ja/`)** と **英語 (`/en/`)** を収録。
  - ルート `/` ではブラウザ言語（および保存済み選択言語）を自動判定してリダイレクトします。
  - `hreflang`、`dir`（RTL 対応）、`Intl.DateTimeFormat`、未翻訳時の自動フォールバック（`en` → `ja`）を標準装備しています。
- **データ駆動設計（新アプリ追加は JSON 1 ファイルだけ）**
  - `src/data/apps/<app-id>.json` を追加するだけで、トップ一覧・検索・カテゴリ絞り込み・詳細ページ・プライバシーポリシーページ・`/api/apps.json` がすべて自動生成されます。
- **端末自動判別＆Google Play 風の安心 UI**
  - Android / iPhone / PC を自動判別して最適な入手導線をハイライト表示。
  - 各アプリ専用のプライバシーポリシー URL（例: `/ja/apps/clear-day-clock/privacy/`）を自動生成するため、Google Play Console 提出用 URL としてそのまま使えます。

## ローカル開発・ビルド（Node.js 20+）

```bash
npm install
npm run dev       # ローカルプレビュー (http://localhost:4321)
npm run build     # 型チェック + 本番ビルド (dist/ へ出力)
npm run preview   # 本番ビルドのローカル確認
```

## GitHub Pages 公開手順

1. GitHub で新しいリポジトリを作成し、このフォルダを `main` ブランチに push します。
2. GitHub リポジトリの **Settings → Pages → Build and deployment → Source** を **「GitHub Actions」** に変更します。
3. 自動でワークフローが走り、数分で公開 URL が発行されます。

## 詳しい運用マニュアル

- [アプリ追加・APK/Playベータ登録・言語追加ガイド](docs/HOW_TO_ADD_APP.md)
