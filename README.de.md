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

```bash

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
