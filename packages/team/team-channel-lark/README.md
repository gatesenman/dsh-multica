# @deepseek-ai/dsh-team-channel-lark

Feishu/Lark provider for `team-channels` over the long connection (WebSocket).

**Owner:** workstream **WS-E**; see [PLAN](../../../docs/multica-alignment/PLAN.md). It registers itself on `ctx.teamChannels` and resolves secrets through `ctx.credentials`. It holds a connection only while an enabled installation of its kind exists.

## Installation

| Kind | Name | Value |
|---|---|---|
| setting | `appId` | App ID (`cli_…`) |
| secret | `appSecret` | App Secret |
| setting | `domain` | `feishu` (default, open.feishu.cn) or `lark` (open.larksuite.com) |
| setting | `apiBaseUrl` | Optional explicit origin |

In the developer console, enable the bot capability, subscribe to `im.message.receive_v1` with "receive events through persistent connection", and grant `im:message` and `im:message:send_as_bot`.

## Behavior

- `POST /callback/ws/endpoint` returns a fresh socket URL and the ping interval. Frames are protobuf (`src/frame.ts`, a clean-room codec of the public frame layout).
- Data frames are reassembled when split (`sum`/`seq`) and acknowledged with `{"code":200}`. The client pings at the advertised interval.
- p2p text messages are DMs. In groups, only messages that @-mention the bot are delivered. Mention placeholders (`@_user_n`) are removed for the bot and rendered as `@Name` for others.
- Conversation keys are `<chat_id>` (top-level p2p) and `<chat_id>/root:<message_id>`. A group mention opens a thread on that message.
- Replies use the tenant access token, which is cached until shortly before it expires. Threads use `/im/v1/messages/<root>/reply` with `reply_in_thread`; top-level DMs use `/im/v1/messages?receive_id_type=chat_id`.

## Live smoke test

```sh
DSH_SMOKE_LARK_APP_ID=cli_… DSH_SMOKE_LARK_APP_SECRET=… [DSH_SMOKE_LARK_DOMAIN=lark] \
  [DSH_SMOKE_CONVERSATION=<chat_id>] pnpm exec tsx packages/team/team-channel-lark/scripts/live-smoke.ts
```

## Known Limitations and Deferred Work

- Only `text` messages are handled. `post`, images, and files are deferred.
- The endpoint error codes are not classified, so every failure retries with backoff. Invalid app credentials surface as fatal through the tenant-token call.

## Model Experience

None. This transport adds no tools or prompts. Inbound text reaches the agent only as ordinary chat messages through `team-channels`.
