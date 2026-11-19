# @deepseek-ai/dsh-team-channels

The team-plane IM channel service (`ctx.teamChannels`). It manages installations (one bot ⇄ one agent), links platform users to workspace members, runs the inbound pipeline, and routes agent replies back to the originating DM, thread, or topic. The platform transports live in the `team-channel-*` provider packages.

**Owner:** workstream **WS-E**; see [PLAN](../../../docs/multica-alignment/PLAN.md).

## Use this package

Mount the default export (`TeamChannelsService`) together with the providers you need. The `team` profile does this in `packages/bundle/team-app/patches/ws-e.patch.yml`. The service injects `storageDomain`, `credentials`, `teamChat`, `teamBoard`, and `teamWorkspaces`. When `webServer` is present, it also registers the webhook ingress `/api/team/hooks/channel/<installationId>`.

| Config | Default | Meaning |
|---|---|---|
| `restartDelayMs` | `60000` | Delay before a failed installation restarts (bad credentials, outage) |
| `bindingCodeTtlMs` | `600000` | Lifetime of an account-binding code |
| `bindingHint` | `Open the team web app → Settings → Channels → Link account` | Where the bot tells unlinked users to redeem their code |
| `maxWebhookBodyBytes` | `1048576` | Largest accepted webhook body |

### Installations

`install(principal, workspaceId, { provider, agentId, settings, credentialRefs, secrets })` requires a workspace owner or admin. Each entry in `secrets` is written to `ctx.credentials` under a generated reference (`DSH_TEAM_CHANNEL_<ID>_<NAME>`). The installation stores only reference names, and `uninstall` removes the references again. Existing references can be passed through `credentialRefs`. A bot fingerprint is derived from the provider plus its identity (app id, bot id, or bot token), so one bot cannot serve two agents (`conflict`).

### Account binding

The first message from an unlinked platform user is answered with a single-use code, for example `ABCD-EFGH`, valid for 10 minutes. A signed-in member redeems it with `redeemBindingCode(principal, code)`, which links that platform user to the member. The code is stored only as a hash. A redeem attempt consumes the code even if it fails. `bindUser` is the trusted direct path and requires workspace membership. `unbindUser` is allowed for the bound user and for owners and admins. `bindings(principal, installationId)` lists an installation's bindings, oldest first: every row for owners and admins, only the caller's own rows for other members, `forbidden` for non-members (contracts v3).

### Inbound pipeline

1. The provider verifies the message (socket authentication or webhook signature) and drops traffic that is not addressed to the bot.
2. The service re-checks the installation id and the rule "DM or bot mention only", and drops duplicate deliveries.
3. Messages are processed in order per conversation.
4. Unlinked users get a binding code. Users who are no longer members are refused.
5. `parseChannelCommand` dispatches the text:
   - `/issue <title>\n<description>` calls `ctx.teamBoard.createIssue`, assigns the issue to the installation's agent, and confirms with `PREFIX-n`.
   - `/new [text]` detaches the current chat, creates and binds a new one, and sends `text` if given.
   - `/clear` calls `ctx.teamChat.clearContext`.
   - Anything else goes to `ctx.teamChat.send`. If the conversation has no chat yet, one is created first and bound through `channelBinding`.
6. `TeamError`s are answered with a short user-facing sentence. Internals are never echoed.

### Outbound replies and isolation

Agent-authored `team/chat-message` events are sent to the bound conversation. `team/run-changed` posts a notice when a chat run is cancelled or fails terminally; failures that will be retried automatically stay silent. Every conversation key gets its own chat: a DM, a Slack or Lark thread, or a Telegram forum topic. Within one group thread, each member has a private chat, but the replies land in the shared thread.

### For provider authors

`src/transport.ts` exports `runReconnectingSocket`, which handles a fresh URL per attempt, heartbeats, backoff, and abort. It also exports `requestJson`, `createSecretResolver`, `chunkText`, `ChannelFatalError` (not retryable), and `ChannelHttpError`. `src/types.ts` declares `TeamChannelWebhookProvider` (the local `handleWebhook` extension). The test helpers in `tests/fakes.ts` and `tests/fake-servers.ts` provide in-memory team services, a real storage-domain harness, and loopback HTTP/WebSocket platform fakes.

## Model Experience

None. This host-side service adds no tools, prompts, or session events. Text from users reaches the model only through `ctx.teamChat.send`, as ordinary chat messages.

## Known Limitations and Deferred Work

- Attachments and rich formatting are deferred. Text goes out as plain text, or as markdown on WeCom.
- `setAgent(principal, installationId, agentId)` re-points a bot at another non-archived agent of the same workspace (owner/admin; validated against `ctx.teamAgents` when it is available). Bindings stay; every conversation of the installation detaches from its chat, so the next message starts a chat with the new agent. The connection is not restarted (contracts v3).
- `setEnabled` toggles an installation (owner/admin); disabled installations hold no connection. `bindUser` now takes the acting principal and is owner/admin-only (contracts v2); members link themselves with `redeemBindingCode`.
- Durable state uses the `team_channels` storage domain on the default backend. Routing it to sqlite is an integrator profile decision.
- The live smoke scripts (one per provider) are manual and env-gated. They are not part of CI.
