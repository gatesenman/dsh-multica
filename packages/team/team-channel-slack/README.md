# @deepseek-ai/dsh-team-channel-slack

Slack provider for `team-channels` over Socket Mode.

**Owner:** workstream **WS-E**; see [PLAN](../../../docs/multica-alignment/PLAN.md). It registers itself on `ctx.teamChannels` and resolves secrets through `ctx.credentials`. It holds a connection only while an enabled installation of its kind exists.

## Installation

| Kind | Name | Value |
|---|---|---|
| secret | `appToken` | App-level token `xapp-…` with `connections:write` (Socket Mode enabled) |
| secret | `botToken` | Bot token `xoxb-…` with `chat:write`, `app_mentions:read`, `im:history` |
| setting | `appId` | Slack app id (bot fingerprint) |
| setting | `apiBaseUrl` | Optional Web API base (default `https://slack.com/api`) |

Subscribe the app to the `app_mention` and `message.im` bot events.

## Behavior

- `auth.test` resolves the bot user. `apps.connections.open` yields a fresh socket URL for every connection, and a `disconnect` envelope triggers an immediate reconnect.
- Every envelope is acknowledged with `{envelope_id}` before it is processed.
- DMs (`message` in an `im` channel) and channel mentions (`app_mention`) are delivered. Bot echoes, edits, and plain channel chatter are not. `<@BOT>` is removed from the text.
- Conversation keys are `<channel>` (top-level DM) and `<channel>/T:<thread_ts>`. A channel mention starts a thread on the mentioning message, so every mention thread is an isolated chat.
- Replies use `chat.postMessage` with `thread_ts`, chunked at 3900 characters.

## Live smoke test

```sh
DSH_SMOKE_SLACK_APP_TOKEN=xapp-… DSH_SMOKE_SLACK_BOT_TOKEN=xoxb-… \
  [DSH_SMOKE_CONVERSATION=<channel id>] [DSH_SMOKE_SECONDS=120] \
  pnpm exec tsx packages/team/team-channel-slack/scripts/live-smoke.ts
```

DM the bot or @-mention it. Each message is echoed back into the same DM or thread. Without the variables, the script prints `skipped` and exits 0.

## Known Limitations and Deferred Work

- Files and blocks are ignored, and replies are plain text (no mrkdwn conversion).
- The HTTP Events API fallback is not implemented. Socket Mode only.

## Model Experience

None. This transport adds no tools or prompts. Inbound text reaches the agent only as ordinary chat messages through `team-channels`.
