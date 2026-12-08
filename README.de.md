# dsh-multica

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · **Deutsch** · [Português](README.pt.md) · [Русский](README.ru.md)

Web / CLI) / Mehrflächen-dsh-Arbeitsbereich für Desktop, Web und CLI

Web / CLI) / Mehrflächen-dsh-Arbeitsbereich für Desktop, Web und CLI

## Screenshots

![Modelleinstellungen](docs/user/guide/providers-models-page.zh.png)

*Modelleinstellungen*

![Formular für einen eigenen Modellanbieter](docs/user/guide/providers-custom-form.zh.png)

*Formular für einen eigenen Modellanbieter*

![Willkommen der Einführung](packages/client/ui-settings-account/src/client/assets/onboarding-welcome-zh.png)

*Willkommen der Einführung*

## Funktionen

- Die Desktop-App (Electron), die Web-App und die CLI teilen eine gemeinsame paketierte Laufzeitumgebung.
- Einstellungen der Modellanbieter, eingebaute Plugins, Agent-Voreinstellungen und Kontoeinführung.
- Nahtstellen für Plugins und Fähigkeiten, Sitzungspersistenz, Werkzeugkatalog und mehr sind in `docs/` dokumentiert.
- Die aktuelle npm-Version ist `0.2.1-alpha.2` (`@deepseek-ai/dsh-desktop` / `@deepseek-ai/dsh`).

## Voraussetzungen

- TypeScript-Monorepository (pnpm / mehrere Pakete)
- Desktop: Electron (`apps/desktop`)
- Web: `apps/web`
- CLI: `apps/cli`

## Installation

Der Quellcode liegt im Wurzelverzeichnis des Repositories. Lesen Sie zuerst die Arbeitsbereichsbefehle in `docs/development.zh.md`. Ein typischer Einstieg:


## Technik

- TypeScript-Monorepository (pnpm / mehrere Pakete)
- Desktop: Electron (apps/desktop)
- Web: apps/web
- CLI: apps/cli

## Dokumentation

- [Lizenzdatei](LICENSE)

## Mitwirken

Issues und Pull Requests sind willkommen. Siehe [CONTRIBUTING.md](CONTRIBUTING.md). Falls [SECURITY.md](SECURITY.md) vorhanden ist, melden Sie Sicherheitsprobleme vertraulich gemäß dieser Datei, und halten Sie sich beim Mitwirken an [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Lizenz

Dieses Projekt steht unter der MIT-Lizenz. Details stehen in der Datei [LICENSE](LICENSE).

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

