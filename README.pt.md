# dsh-multica

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · **Português** · [Русский](README.ru.md)

Web / CLI) / Espaço de trabalho dsh de várias superfícies para ambiente de trabalho, Web e CLI

Web / CLI) / Espaço de trabalho dsh de várias superfícies para ambiente de trabalho, Web e CLI

## Capturas de ecrã

![Definições do modelo](docs/user/guide/providers-models-page.zh.png)

*Definições do modelo*

![Formulário de fornecedor de modelos personalizado](docs/user/guide/providers-custom-form.zh.png)

*Formulário de fornecedor de modelos personalizado*

![Boas-vindas da integração](packages/client/ui-settings-account/src/client/assets/onboarding-welcome-zh.png)

*Boas-vindas da integração*

## Funcionalidades

- A aplicação de ambiente de trabalho (Electron), a Web e a CLI partilham um mesmo runtime empacotado.
- Definições de fornecedores de modelos, plugins incluídos, predefinições de agentes e acompanhamento da conta.
- Os pontos de junção de plugins e capacidades, a persistência de sessão, o catálogo de ferramentas e mais estão documentados em `docs/`.
- A versão npm atual é `0.2.1-alpha.2` (`@deepseek-ai/dsh-desktop` / `@deepseek-ai/dsh`).

## Requisitos

- Monorepositório TypeScript (pnpm / vários pacotes)
- Ambiente de trabalho: Electron (`apps/desktop`)
- Web: `apps/web`
- CLI: `apps/cli`

## Instalação

O código está na raiz do repositório. Leia primeiro os comandos do espaço de trabalho em `docs/development.zh.md`. Um ponto de entrada típico:


## Stack tecnológica

- Monorepositório TypeScript (pnpm / vários pacotes)
- Ambiente de trabalho: Electron (apps/desktop)
- Web: apps/web
- CLI: apps/cli

## Documentação

- [Ficheiro de licença](LICENSE)

## Contribuir

Issues e pull requests são bem-vindos. Consulte [CONTRIBUTING.md](CONTRIBUTING.md). Se existir [SECURITY.md](SECURITY.md), reporte problemas de segurança em privado conforme esse ficheiro, e siga [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) ao participar.

## Licença

Este projeto é licenciado sob a licença MIT. Consulte o ficheiro [LICENSE](LICENSE) para mais pormenores.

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

