# @deepseek-ai/dsh-team-channel-telegram

Telegram provider for `team-channels`: Bot API long polling, with an optional webhook mode.

**Owner:** workstream **WS-E**; see [PLAN](../../../docs/multica-alignment/PLAN.md). It registers itself on `ctx.teamChannels` and resolves secrets through `ctx.credentials`. It holds a connection only while an enabled installation of its kind exists.

## Installation

| Kind | Name | Value |
|---|---|---|
| secret | `botToken` | Token from @BotFather |
| setting | `mode` | `polling` (default) or `webhook` |
| setting | `webhookUrl` | Webhook mode only: the public URL of `/api/team/hooks/channel/<installationId>` |
| secret | `webhookSecret` | Webhook mode only: secret token Telegram echoes in `X-Telegram-Bot-Api-Secret-Token` |
| setting | `apiBaseUrl` | Optional (default `https://api.telegram.org`) |

For group use, disable privacy mode in BotFather, or rely on mentions, commands, and replies, which privacy mode still delivers.

## Behavior

- Polling mode calls `deleteWebhook`, then loops `getUpdates` (25 s long poll) with an advancing offset and backoff on errors. An unauthorized token is fatal.
- Webhook mode calls `setWebhook` with the secret token. `team-channels` routes `/api/team/hooks/channel/<id>` deliveries here, and each is verified with a constant-time compare (401 on mismatch).
- Private chats are DMs. In groups, a message counts when it contains `@botname`, a `text_mention` of the bot, a command addressed to it (`/issue@botname`), or a reply to one of the bot's messages. The mention is removed before command parsing.
- Conversation keys are `<chat_id>` and `<chat_id>/topic:<message_thread_id>` for forum topics. Replies go back into the topic and are chunked at 4096 characters.
- Captions are treated as text, so a photo with a question still reaches the agent.

## Live smoke test

```sh
DSH_SMOKE_TELEGRAM_BOT_TOKEN=123:ABC… [DSH_SMOKE_CONVERSATION=<chat_id>] [DSH_SMOKE_SECONDS=120] \
  pnpm exec tsx packages/team/team-channel-telegram/scripts/live-smoke.ts
```

The script runs in polling mode. Set `DSH_SMOKE_TELEGRAM_API_BASE_URL` to point it at a proxy or a local Bot API server.

## Known Limitations and Deferred Work

- Media content is not downloaded; only captions are used.
- In webhook mode, `team-channels` answers 200 before the agent runs. Telegram does not retry an accepted delivery that later fails inside the service.

## Model Experience

None. This transport adds no tools or prompts. Inbound text reaches the agent only as ordinary chat messages through `team-channels`.
