# @deepseek-ai/dsh-team-channel-dingtalk

DingTalk provider for `team-channels` over Stream mode.

**Owner:** workstream **WS-E**; see [PLAN](../../../docs/multica-alignment/PLAN.md). It registers itself on `ctx.teamChannels` and resolves secrets through `ctx.credentials`. It holds a connection only while an enabled installation of its kind exists.

## Installation

| Kind | Name | Value |
|---|---|---|
| setting | `clientId` | AppKey of the internal app |
| secret | `clientSecret` | AppSecret |
| setting | `robotCode` | Optional robot code (defaults to the AppKey) |
| setting | `apiBaseUrl` | Optional (default `https://api.dingtalk.com`) |

Create a robot with "Stream mode" message receiving and grant the robot send-message permissions.

## Behavior

- `POST /v1.0/gateway/connections/open` subscribes the robot callback topic `/v1.0/im/bot/messages/get` and returns an endpoint and a single-use ticket.
- `SYSTEM ping` frames are echoed, and `SYSTEM disconnect` triggers a reconnect. Every other frame is acknowledged with `code: 200`.
- Single chats (`conversationType` 1) are DMs. Group robots only receive @-messages, which `isInAtList` confirms.
- DingTalk has no threads, so isolation is per chat. Conversation keys are `user:<staffId>` and `group:<openConversationId>`.
- Replies use an app access token (cached) with `robot/oToMessages/batchSend` or `robot/groupMessages/send` (`sampleText`), chunked at 4000 characters.

## Live smoke test

```sh
DSH_SMOKE_DINGTALK_CLIENT_ID=… DSH_SMOKE_DINGTALK_CLIENT_SECRET=… [DSH_SMOKE_DINGTALK_ROBOT_CODE=…] \
  [DSH_SMOKE_CONVERSATION=user:<staffId>] pnpm exec tsx packages/team/team-channel-dingtalk/scripts/live-smoke.ts
```

## Known Limitations and Deferred Work

- Only text messages are handled; pictures, rich text, and files are deferred.
- `sessionWebhook` replies are not used, so senders without a `senderStaffId` (external users) are ignored.

## Model Experience

None. This transport adds no tools or prompts. Inbound text reaches the agent only as ordinary chat messages through `team-channels`.
