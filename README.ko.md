# dsh-multica

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · **한국어** · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt.md) · [Русский](README.ru.md)

Web / CLI) / 데스크톱, 웹, CLI를 위한 다중 표면 dsh 작업 공간

Web / CLI) / 데스크톱, 웹, CLI를 위한 다중 표면 dsh 작업 공간

## 스크린샷

![모델 설정](docs/user/guide/providers-models-page.zh.png)

*모델 설정*

![사용자 지정 모델 공급자 양식](docs/user/guide/providers-custom-form.zh.png)

*사용자 지정 모델 공급자 양식*

![온보딩 환영](packages/client/ui-settings-account/src/client/assets/onboarding-welcome-zh.png)

*온보딩 환영*

## 기능

- 데스크톱 앱(Electron), 웹, CLI가 하나의 패키징된 런타임을 공유합니다.
- 모델 제공자 설정, 내장 플러그인, Agent 프리셋, 계정 안내.
- 플러그인과 기능 이음새, 세션 유지, 도구 목록 등은 `docs/`에 문서화되어 있습니다.
- 현재 npm 버전은 `0.2.1-alpha.2`입니다(`@deepseek-ai/dsh-desktop` / `@deepseek-ai/dsh`).

## 요구 사항

- TypeScript 모노레포(pnpm / 여러 패키지)
- 데스크톱: Electron(`apps/desktop`)
- 웹: `apps/web`
- CLI: `apps/cli`

## 설치

소스는 저장소 루트에 있습니다. 먼저 `docs/development.zh.md`의 작업 공간 명령을 읽으세요. 일반적인 진입점:

```bash

## 기술 스택

- TypeScript 단일 저장소(pnpm / 여러 패키지)
- 데스크톱: Electron(apps/desktop)
- Web: apps/web
- CLI: apps/cli

## 관련 문서

- [라이선스 파일](LICENSE)

## 기여

이슈와 풀 리퀘스트를 환영합니다. 자세한 내용은 [CONTRIBUTING.md](CONTRIBUTING.md)를 참고하세요. [SECURITY.md](SECURITY.md)가 있으면 그 안내에 따라 보안 문제를 비공개로 보고하고, 참여 시 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)를 지켜 주세요.

## 라이선스

이 프로젝트는 MIT 라이선스입니다. 자세한 내용은 [LICENSE](LICENSE) 파일을 참고하세요.
