# dsh-multica

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · **日本語** · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt.md) · [Русский](README.ru.md)

Web / CLI） / デスクトップ、Web、CLI 向けの複数面 dsh ワークスペース

Web / CLI） / デスクトップ、Web、CLI 向けの複数面 dsh ワークスペース

## スクリーンショット

![モデル設定](docs/user/guide/providers-models-page.zh.png)

*モデル設定*

![カスタムモデルプロバイダのフォーム](docs/user/guide/providers-custom-form.zh.png)

*カスタムモデルプロバイダのフォーム*

![オンボーディングの歓迎](packages/client/ui-settings-account/src/client/assets/onboarding-welcome-zh.png)

*オンボーディングの歓迎*

## 機能

- デスクトップ（Electron）、Web、CLI は同じパッケージ化ランタイムを共有します。
- モデル提供元の設定、内蔵プラグイン、Agent プリセット、アカウント案内。
- プラグインと機能のつなぎ目、セッションの永続化、ツール一覧などは `docs/` にあります。
- 現在の npm 版は `0.2.1-alpha.2` です（`@deepseek-ai/dsh-desktop` / `@deepseek-ai/dsh`）。

## 動作環境

- TypeScript モノレポ（pnpm / 複数パッケージ）
- デスクトップ：Electron（`apps/desktop`）
- Web：`apps/web`
- CLI：`apps/cli`

## インストール

ソースはリポジトリのルートにあります。まず `docs/development.zh.md` のワークスペースコマンドを読んでください。典型的な入り口：


## 技術スタック

- TypeScript 単一リポジトリ（pnpm / 複数パッケージ）
- デスクトップ：Electron（apps/desktop）
- Web：apps/web
- CLI：apps/cli

## 関連ドキュメント

- [ライセンスファイル](LICENSE)

## 貢献

Issue とプルリクエストを歓迎します。詳細は [CONTRIBUTING.md](CONTRIBUTING.md) を参照してください。 [SECURITY.md](SECURITY.md) がある場合は、その手順に従ってセキュリティ問題を非公開で報告し、参加時は [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) を守ってください。

## ライセンス

このプロジェクトは MIT ライセンスです。詳細は [LICENSE](LICENSE) を参照してください。

## 版本检查与更新

- **当前版本**：见本仓库 `package.json` / `VERSION` / 应用关于对话框中的版本号。
- **检查最新版**：打开 [GitHub Releases](https://github.com/gatesenman/dsh-multica/releases/latest)，或在桌面应用中使用 **帮助 → 检查更新…**（若提供）。
- **在线更新**：桌面安装版可从关于/帮助入口下载最新 Release 安装包并打开安装；库与 CLI 请使用对应包管理器或 `git pull` 后按文档重新安装。
- **命令行检查（可选）**：

```bash
curl -s https://api.github.com/repos/gatesenman/dsh-multica/releases/latest | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('tag_name'), d.get('html_url'))"
```

## 版权说明

Copyright © 2026 gaosichun540（ken · https://x.com/gaosichun540）

