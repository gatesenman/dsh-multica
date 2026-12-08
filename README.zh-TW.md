# dsh-multica

[English](README.md) · [简体中文](README.zh-CN.md) · **繁體中文** · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt.md) · [Русский](README.ru.md)

dsh-multica — dsh 多端工作區（桌面

**0.2.1-alpha.2** · dsh 的多端工作區：桌面殼、Web、CLI 與插件體系，用於配置模型、會話和智能體運行時。

*模型設定 / Model settings*

*自定義模型提供商 / Custom model provider form*

*歡迎引導 / Onboarding welcome*

- 桌面端（Electron）、Web 與 CLI 共用一套包化運行時。
- 模型提供商配置、內建插件、Agent 預設與賬戶引導。
- 插件與能力縫合點、會話持久化、工具目錄等，文檔在 `docs/`。
- 當前 npm 版本爲 `0.2.1-alpha.2`（`@deepseek-ai/dsh-desktop` / `@deepseek-ai/dsh`）。

- TypeScript 單倉庫（pnpm / 多 package）
- 桌面：Electron（`apps/desktop`）
- Web：`apps/web`
- CLI：`apps/cli`

源碼在倉庫根目錄。請先閱讀 `docs/development.zh.md` 中的工作區命令。典型入口：

```bash
```
使用者指南中的模型配置截圖見 `docs/user/guide/`。

## 介面截圖

![模型設定](docs/user/guide/providers-models-page.zh.png)

*模型設定*

![自定義模型提供商](docs/user/guide/providers-custom-form.zh.png)

*自定義模型提供商*

![歡迎引導](packages/client/ui-settings-account/src/client/assets/onboarding-welcome-zh.png)

*歡迎引導*

## 功能特色

- 桌面端（Electron）、Web 與 CLI 共用一套包化運行時。
- 模型提供商配置、內建插件、Agent 預設與賬戶引導。
- 插件與能力縫合點、會話持久化、工具目錄等，文檔在 `docs/`。
- 當前 npm 版本爲 `0.2.1-alpha.2`（`@deepseek-ai/dsh-desktop` / `@deepseek-ai/dsh`）。

## 執行環境

- TypeScript 單倉庫（pnpm / 多 package）
- 桌面：Electron（`apps/desktop`）
- Web：`apps/web`
- CLI：`apps/cli`

## 安裝

源碼在倉庫根目錄。請先閱讀 `docs/development.zh.md` 中的工作區命令。典型入口：


## 技術棧

- TypeScript 單倉庫（pnpm / 多 package）
- 桌面：Electron（apps/desktop）
- Web：apps/web
- CLI：apps/cli

## 相關文件

- [許可證文件](LICENSE)

## 貢獻

歡迎透過 Issue 和 Pull Request 參與，詳見 [CONTRIBUTING.md](CONTRIBUTING.md)。安全問題請按 [SECURITY.md](SECURITY.md) 私下回報。參與時請遵守 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

## 安全性

請透過 [GitHub Security Advisories](https://github.com/gatesenman/dsh-multica/security/advisories/new) 私下回報安全漏洞，不要在公開 Issue 中回報。詳見 [SECURITY.md](SECURITY.md)。

## 授權條款

本專案使用 MIT 授權條款。詳見 [LICENSE](LICENSE) 檔案。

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

