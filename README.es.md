# dsh-multica

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · **Español** · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt.md) · [Русский](README.ru.md)

Web / CLI) / Espacio de trabajo dsh de varias superficies para escritorio, web y CLI

Web / CLI) / Espacio de trabajo dsh de varias superficies para escritorio, web y CLI

## Capturas de pantalla

![Ajustes del modelo](docs/user/guide/providers-models-page.zh.png)

*Ajustes del modelo*

![Formulario de proveedor de modelos personalizado](docs/user/guide/providers-custom-form.zh.png)

*Formulario de proveedor de modelos personalizado*

![Bienvenida de incorporación](packages/client/ui-settings-account/src/client/assets/onboarding-welcome-zh.png)

*Bienvenida de incorporación*

## Funciones

- La aplicación de escritorio (Electron), la web y la CLI comparten un mismo tiempo de ejecución empaquetado.
- Ajustes de proveedores de modelos, complementos integrados, preajustes de agentes y guía de la cuenta.
- Los puntos de unión de complementos y capacidades, la persistencia de sesión, el catálogo de herramientas y más están documentados en `docs/`.
- La versión actual de npm es `0.2.1-alpha.2` (`@deepseek-ai/dsh-desktop` / `@deepseek-ai/dsh`).

## Requisitos

- Monorepositorio TypeScript (pnpm / varios paquetes)
- Escritorio: Electron (`apps/desktop`)
- Web: `apps/web`
- CLI: `apps/cli`

## Instalación

El código está en la raíz del repositorio. Lea primero los comandos del espacio de trabajo en `docs/development.zh.md`. Una entrada típica:


## Stack tecnológico

- Monorepositorio TypeScript (pnpm / varios paquetes)
- Escritorio: Electron (apps/desktop)
- Web: apps/web
- CLI: apps/cli

## Documentación

- [Archivo de licencia](LICENSE)

## Contribuir

Se aceptan incidencias y solicitudes de incorporación. Consulte [CONTRIBUTING.md](CONTRIBUTING.md). Si existe [SECURITY.md](SECURITY.md), informe los problemas de seguridad en privado según ese documento, y siga [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) al participar.

## Licencia

Este proyecto se publica bajo la licencia MIT. Consulte el archivo [LICENSE](LICENSE) para más detalles.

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

