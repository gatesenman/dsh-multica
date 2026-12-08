# dsh-multica

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt.md) · **Русский**

Web / CLI) / Многоповерхностное рабочее пространство dsh для рабочего стола, веба и CLI

Web / CLI) / Многоповерхностное рабочее пространство dsh для рабочего стола, веба и CLI

## Снимки экрана

![Настройки модели](docs/user/guide/providers-models-page.zh.png)

*Настройки модели*

![Форма пользовательского поставщика моделей](docs/user/guide/providers-custom-form.zh.png)

*Форма пользовательского поставщика моделей*

![Приветствие при вводе](packages/client/ui-settings-account/src/client/assets/onboarding-welcome-zh.png)

*Приветствие при вводе*

## Возможности

- Настольное приложение (Electron), веб-приложение и CLI используют одну упакованную среду выполнения.
- Настройки поставщиков моделей, встроенные плагины, пресеты агентов и сопровождение учётки.
- Точки стыковки плагинов и возможностей, сохранение сессии, каталог инструментов и другое описаны в `docs/`.
- Текущая версия npm — `0.2.1-alpha.2` (`@deepseek-ai/dsh-desktop` / `@deepseek-ai/dsh`).

## Требования

- Монорепозиторий TypeScript (pnpm / несколько пакетов)
- Рабочий стол: Electron (`apps/desktop`)
- Веб: `apps/web`
- CLI: `apps/cli`

## Установка

Исходный код в корне репозитория. Сначала прочитайте команды рабочего пространства в `docs/development.zh.md`. Типичная точка входа:


## Технологии

- Монорепозиторий TypeScript (pnpm / несколько пакетов)
- Рабочий стол: Electron (apps/desktop)
- Веб: apps/web
- CLI: apps/cli

## Документация

- [Файл лицензии](LICENSE)

## Участие

Приветствуются обращения и запросы на слияние. См. [CONTRIBUTING.md](CONTRIBUTING.md). Если есть [SECURITY.md](SECURITY.md), сообщайте о проблемах безопасности конфиденциально по описанной там процедуре и соблюдайте [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Лицензия

Этот проект распространяется по лицензии MIT. Подробности см. в файле [LICENSE](LICENSE).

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

