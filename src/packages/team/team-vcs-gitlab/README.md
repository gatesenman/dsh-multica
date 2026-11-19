# @deepseek-ai/dsh-team-vcs-gitlab

GitLab provider for [`ctx.teamVcs`](../team-vcs/README.md). It is a function plugin (`inject: [teamVcs, credentials]`) that registers its provider for its own lifetime. Owner: workstream **WS-D**.

| Aspect | Behaviour |
|---|---|
| Token | `PRIVATE-TOKEN` (`read_api`), checked with `GET /api/v4/user`. baseUrl is the instance URL |
| Webhook signature | `X-Gitlab-Token` (the secret verbatim, constant-time compared) |
| Events | Merge Request Hook |
| Refresh | `GET /projects/:path/merge_requests/:iid` (head pipeline + detailed merge status) |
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
