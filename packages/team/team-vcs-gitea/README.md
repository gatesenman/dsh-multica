# @deepseek-ai/dsh-team-vcs-gitea

Gitea and Forgejo provider for [`ctx.teamVcs`](../team-vcs/README.md). It is a function plugin (`inject: [teamVcs, credentials]`) that registers its provider for its own lifetime. Owner: workstream **WS-D**.

| Aspect | Behaviour |
|---|---|
| Token | `Authorization: token`, checked with `GET /api/v1/user`. baseUrl is the instance URL |
| Webhook signature | `X-Gitea-Signature` / `X-Forgejo-Signature` (hex HMAC-SHA256 of the raw body) |
| Events | `pull_request`, `pull_request_sync` |
| Refresh | `GET /api/v1/repos/{repo}/pulls/{n}` + combined commit status |
| Manual link | Fetches a PR by its web URL on the connection's own host |

Tests run against recorded payload fixtures in `tests/fixtures/` (signed with `fixture-webhook-secret`) and a fake host; they make no network calls.

## Model Experience

### Provider adapter

#### What the model sees

Nothing; the provider only normalizes host data for `team-vcs`.

#### Token effect

Zero.

#### KV Cache effect

Independent.

## Known Limitations and Deferred Work

- Only pull/merge request events are consumed; CI-only events are deferred (see the team-vcs README).
- One package registers two provider kinds, `gitea` and `forgejo`; Forgejo prefers `X-Forgejo-*` headers and falls back to the Gitea-compatible ones.
