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

```bash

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
