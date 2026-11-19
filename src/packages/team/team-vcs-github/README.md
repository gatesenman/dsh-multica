# @deepseek-ai/dsh-team-vcs-github

GitHub provider for [`ctx.teamVcs`](../team-vcs/README.md). It is a function plugin (`inject: [teamVcs, credentials]`) that registers its provider for its own lifetime. Owner: workstream **WS-D**.

| Aspect | Behaviour |
|---|---|
| Token | PAT (`Authorization: Bearer`) checked with `GET /user`. For GitHub Enterprise Server, use `https://<host>/api/v3` as baseUrl |
| Webhook signature | `X-Hub-Signature-256` (`sha256=` HMAC-SHA256 of the raw body) |
| Events | `pull_request` (others, e.g. `ping`, are verified then ignored) |
| Refresh | `GET /repos/{repo}/pulls/{n}` + check runs + combined status |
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
- GitHub App installation (app id + private key) is deferred; PAT + webhook covers single-repo and org use.
