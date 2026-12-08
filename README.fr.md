# dsh-multica

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · **Français** · [Deutsch](README.de.md) · [Português](README.pt.md) · [Русский](README.ru.md)

Web / CLI) / Espace de travail dsh multi-surfaces pour bureau, Web et CLI

Web / CLI) / Espace de travail dsh multi-surfaces pour bureau, Web et CLI

## Captures d'écran

![Paramètres du modèle](docs/user/guide/providers-models-page.zh.png)

*Paramètres du modèle*

![Formulaire de fournisseur de modèles personnalisé](docs/user/guide/providers-custom-form.zh.png)

*Formulaire de fournisseur de modèles personnalisé*

![Accueil de prise en main](packages/client/ui-settings-account/src/client/assets/onboarding-welcome-zh.png)

*Accueil de prise en main*

## Fonctionnalités

- L'application bureau (Electron), le Web et la CLI partagent un même runtime empaqueté.
- Configuration des fournisseurs de modèles, plugins intégrés, préréglages d'agents et accompagnement du compte.
- Les points de jonction des plugins et des capacités, la persistance de session, le catalogue d'outils, etc. sont documentés dans `docs/`.
- La version npm actuelle est `0.2.1-alpha.2` (`@deepseek-ai/dsh-desktop` / `@deepseek-ai/dsh`).

## Prérequis

- Monodépôt TypeScript (pnpm / plusieurs paquets)
- Bureau : Electron (`apps/desktop`)
- Web : `apps/web`
- CLI : `apps/cli`

## Installation

Les sources sont à la racine du dépôt. Lisez d'abord les commandes d'espace de travail dans `docs/development.zh.md`. Un point d'entrée typique :


## Pile technique

- Monodépôt TypeScript (pnpm / plusieurs paquets)
- Bureau : Electron (apps/desktop)
- Web : apps/web
- CLI : apps/cli

## Documentation

- [Fichier de licence](LICENSE)

## Contribution

Les issues et les pull requests sont les bienvenues. Voir [CONTRIBUTING.md](CONTRIBUTING.md). Si [SECURITY.md](SECURITY.md) existe, signalez les problèmes de sécurité en privé selon ce document, et respectez [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) lorsque vous participez.

## Licence

Ce projet est placé sous licence MIT. Voir le fichier [LICENSE](LICENSE) pour les détails.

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

