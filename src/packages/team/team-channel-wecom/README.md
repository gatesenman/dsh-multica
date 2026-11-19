# @deepseek-ai/dsh-team-channel-wecom

WeCom (企业微信) smart-bot provider for `team-channels` over the bot long connection.

**Owner:** workstream **WS-E**; see [PLAN](../../../docs/multica-alignment/PLAN.md). It registers itself on `ctx.teamChannels` and resolves secrets through `ctx.credentials`. It holds a connection only while an enabled installation of its kind exists.

## Installation

| Kind | Name | Value |
|---|---|---|
| setting | `botId` | Smart bot id |
| secret | `secret` | Long-connection secret |
| setting | `wsUrl` | Optional (default `wss://openws.work.weixin.qq.com`) |
| setting | `botName` | Optional display name, stripped from group mentions |

## Behavior

- After the socket opens, the client sends `aibot_subscribe` with the bot id and secret. A rejected subscription is fatal. The client sends `ping` every 30 s.
- `aibot_msg_callback` text frames are delivered. Single chats are DMs, and group messages arrive only when the bot is @-mentioned. A `disconnected_event` triggers a reconnect.
- Conversation keys are `single:<userid>` and `group:<chatid>` (per-chat isolation; WeCom has no threads).
- Replies are proactive `aibot_send_msg` markdown frames over the live connection. Each waits for its `req_id` acknowledgement and is chunked at 1000 characters to stay under 4096 bytes.

## Live smoke test

```sh
DSH_SMOKE_WECOM_BOT_ID=… DSH_SMOKE_WECOM_SECRET=… [DSH_SMOKE_WECOM_BOT_NAME=…] \
  [DSH_SMOKE_CONVERSATION=single:<userid>] pnpm exec tsx packages/team/team-channel-wecom/scripts/live-smoke.ts
```

## Known Limitations and Deferred Work

- The frame shapes follow the public smart-bot long-connection description. Before production use, confirm them with the live smoke test, especially `aibot_send_msg` for single chats.
- Sends fail while the bot is disconnected (the service logs it). Nothing is queued.
- Images, files, and streaming replies are deferred.

## Model Experience

None. This transport adds no tools or prompts. Inbound text reaches the agent only as ordinary chat messages through `team-channels`.
