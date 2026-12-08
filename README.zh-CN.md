# dsh-multica

[English](README.md) · **简体中文** · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt.md) · [Русский](README.ru.md)

dsh-multica — dsh 多端工作区（桌面

**0.2.1-alpha.2** · dsh 的多端工作区：桌面壳、Web、CLI 与插件体系，用于配置模型、会话和智能体运行时。

*模型设置 / Model settings*

*自定义模型提供商 / Custom model provider form*

*欢迎引导 / Onboarding welcome*

- 桌面端（Electron）、Web 与 CLI 共用一套包化运行时。
- 模型提供商配置、内置插件、Agent 预设与账户引导。
- 插件与能力缝合点、会话持久化、工具目录等，文档在 `docs/`。
- 当前 npm 版本为 `0.2.1-alpha.2`（`@deepseek-ai/dsh-desktop` / `@deepseek-ai/dsh`）。

- TypeScript 单仓库（pnpm / 多 package）
- 桌面：Electron（`apps/desktop`）
- Web：`apps/web`
- CLI：`apps/cli`

源码在仓库根目录。请先阅读 `docs/development.zh.md` 中的工作区命令。典型入口：

```bash
```
用户指南中的模型配置截图见 `docs/user/guide/`。

## 界面截图

![模型设置](docs/user/guide/providers-models-page.zh.png)

*模型设置*

![自定义模型提供商](docs/user/guide/providers-custom-form.zh.png)

*自定义模型提供商*

![欢迎引导](packages/client/ui-settings-account/src/client/assets/onboarding-welcome-zh.png)

*欢迎引导*

## 功能特性

- 桌面端（Electron）、Web 与 CLI 共用一套包化运行时。
- 模型提供商配置、内置插件、Agent 预设与账户引导。
- 插件与能力缝合点、会话持久化、工具目录等，文档在 `docs/`。
- 当前 npm 版本为 `0.2.1-alpha.2`（`@deepseek-ai/dsh-desktop` / `@deepseek-ai/dsh`）。

## 运行环境

- TypeScript 单仓库（pnpm / 多 package）
- 桌面：Electron（`apps/desktop`）
- Web：`apps/web`
- CLI：`apps/cli`

## 安装

源码在仓库根目录。请先阅读 `docs/development.zh.md` 中的工作区命令。典型入口：


## 技术栈

- TypeScript 单仓库（pnpm / 多 package）
- 桌面：Electron（apps/desktop）
- Web：apps/web
- CLI：apps/cli

## 相关文档

- [许可证文件](LICENSE)

## 贡献

欢迎通过 Issue 和 Pull Request 参与，详见 [CONTRIBUTING.md](CONTRIBUTING.md)。安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。参与时请遵守 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

## 安全

请通过 [GitHub Security Advisories](https://github.com/gatesenman/dsh-multica/security/advisories/new) 私下报告安全漏洞，不要在公开 Issue 中报告。详见 [SECURITY.md](SECURITY.md)。

## 许可证

本项目使用 MIT 许可证。详见 [LICENSE](LICENSE) 文件。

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

