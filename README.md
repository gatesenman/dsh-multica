# dsh-multica

**English** · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt.md) · [Русский](README.ru.md)

Web / CLI) / Multi-surface dsh workspace for desktop, web, and CLI

Web / CLI) / Multi-surface dsh workspace for desktop, web, and CLI

## Screenshots

![Model settings](docs/user/guide/providers-models-page.zh.png)

*Model settings*

![Custom model provider form](docs/user/guide/providers-custom-form.zh.png)

*Custom model provider form*

![Onboarding welcome](packages/client/ui-settings-account/src/client/assets/onboarding-welcome-zh.png)

*Onboarding welcome*

## Features

- The desktop app (Electron), the web app, and the CLI share one packaged runtime.
- Model-provider settings, built-in plugins, Agent presets, and account onboarding.
- Plugin and capability join points, session persistence, a tool catalog, and more are documented in `docs/`.
- The current npm version is `0.2.1-alpha.2` (`@deepseek-ai/dsh-desktop` / `@deepseek-ai/dsh`).

## Requirements

- TypeScript monorepo (pnpm / multiple packages)
- Desktop: Electron (`apps/desktop`)
- Web: `apps/web`
- CLI: `apps/cli`

## Installation

Source is at the repository root. First read the workspace commands in `docs/development.zh.md`. A typical entry point:


## Tech stack

- TypeScript monorepo (pnpm / multiple packages)
- Desktop: Electron (apps/desktop)
- Web：apps/web
- CLI：apps/cli

## Documentation

- [License file](LICENSE)

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). Please report security issues privately as described in [SECURITY.md](SECURITY.md), and follow [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) when participating.

## Security

Please report vulnerabilities privately via [GitHub Security Advisories](https://github.com/gatesenman/dsh-multica/security/advisories/new). Do not open public issues for security reports. See [SECURITY.md](SECURITY.md).

## License

This project is licensed under the MIT license. See the [LICENSE](LICENSE) file for details.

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

