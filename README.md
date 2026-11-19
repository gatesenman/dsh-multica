# dsh-multica

**0.2.1-alpha.2** · dsh 的多端工作区：桌面壳、Web、CLI 与插件体系，用于配置模型、会话和智能体运行时。

## 界面截图

![模型设置](src/docs/user/guide/providers-models-page.zh.png)

*模型设置 / Model settings*

![自定义模型提供商](src/docs/user/guide/providers-custom-form.zh.png)

*自定义模型提供商 / Custom model provider form*

![欢迎引导](src/packages/client/ui-settings-account/src/client/assets/onboarding-welcome-zh.png)

*欢迎引导 / Onboarding welcome*

## 功能特性

- 桌面端（Electron）、Web 与 CLI 共用一套包化运行时。
- 模型提供商配置、内置插件、Agent 预设与账户引导。
- 插件与能力缝合点、会话持久化、工具目录等，文档在 `src/docs/`。
- 当前 npm 版本为 `0.2.1-alpha.2`（`@deepseek-ai/dsh-desktop` / `@deepseek-ai/dsh`）。

## 技术栈

- TypeScript 单仓库（pnpm / 多 package）
- 桌面：Electron（`src/apps/desktop`）
- Web：`src/apps/web`
- CLI：`src/apps/cli`

## 从源码运行

源码在 `src/`。请先阅读 `src/README.md` 与 `src/docs/development.zh.md` 中的工作区命令。典型入口：

```bash
cd src
# 按根 package.json / Makefile 安装并启动桌面或 Web
```

用户指南中的模型配置截图见 `src/docs/user/guide/`。

## 文档

- [源码 README](src/README.md)
- [架构（中文）](src/docs/architecture.zh.md)
- [开发（中文）](src/docs/development.zh.md)
- [CLI 帮助（中文）](src/docs/cli-help.zh.md)

## 许可证

相关 package.json（如 `src/package.json`、`src/apps/desktop/package.json`）声明为 MIT。仓库根目录未附带 LICENSE 文件。

---

## English

# dsh-multica

**0.2.1-alpha.2** · A multi-surface workspace for dsh: desktop shell, web app, CLI, and a plugin system for models, sessions, and agent runtimes.

## Screenshots

![Model settings](src/docs/user/guide/providers-models-page.zh.png)

*模型设置 / Model settings*

![Custom model provider form](src/docs/user/guide/providers-custom-form.zh.png)

*自定义模型提供商 / Custom model provider form*

![Onboarding welcome](src/packages/client/ui-settings-account/src/client/assets/onboarding-welcome-zh.png)

*欢迎引导 / Onboarding welcome*

## Features

- Electron desktop, web, and CLI share one packaged runtime.
- Model-provider setup, built-in plugins, agent presets, and account onboarding.
- Plugin seams, session persistence, and tool catalogs are documented in `src/docs/`.
- The npm version is `0.2.1-alpha.2` (`@deepseek-ai/dsh-desktop` / `@deepseek-ai/dsh`).

## Tech stack

- TypeScript 单仓库（pnpm / 多 package）
- 桌面：Electron（`src/apps/desktop`）
- Web：`src/apps/web`
- CLI：`src/apps/cli`

## Getting started

Source is under `src/`. Start from `src/README.md` and `src/docs/development.md` for workspace commands. Typical entry:

```bash
cd src
# Install and start desktop or web using the root package.json / Makefile
```

User-guide screenshots for model setup are in `src/docs/user/guide/`.

## Documentation

- [源码 README](src/README.md)
- [架构（中文）](src/docs/architecture.zh.md)
- [开发（中文）](src/docs/development.zh.md)
- [CLI 帮助（中文）](src/docs/cli-help.zh.md)

## License

Related package.json files (for example `src/package.json` and `src/apps/desktop/package.json`) declare MIT. There is no LICENSE file at the repository root.

