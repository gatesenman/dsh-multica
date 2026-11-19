# @deepseek-ai/dsh-team-vcs

Git host integrations for the dsh team plane, registered as `ctx.teamVcs`. It manages connections, the signed webhook ingress, pull/merge request records, linking to issues, CI and mergeability mirroring, and the rule that moves an issue when all its PRs merge. Providers register through `registerProvider`:

- [`team-vcs-github`](../team-vcs-github/README.md)
- [`team-vcs-gitlab`](../team-vcs-gitlab/README.md)
- [`team-vcs-gitea`](../team-vcs-gitea/README.md) (Gitea and Forgejo)

Owner: workstream **WS-D**.

## Use this package

Mount the default export on a Host with `storageDomain`, `webServer`, and `credentials`. The service reads `teamWorkspaces`, `teamAccess`, and `teamBoard` through `ctx.get`.

| Config | Default | Meaning |
|---|---|---|
| `publicBaseUrl` | listener origin | Origin used in returned webhook URLs (set it behind a proxy or tunnel). |

### Operations

- **`connect(principal, workspaceId, { provider, baseUrl, token })`.** Owners and admins only. The service stores the token and a freshly generated 256-bit webhook secret through `ctx.credentials`. Records hold only the reference names `TEAM_VCS_<ID>_TOKEN` and `TEAM_VCS_<ID>_WEBHOOK_SECRET`. It then verifies the token with the provider; on failure it removes both credentials. It returns the connection, the webhook URL, and the secret, once.
- **`rotateWebhookSecret(principal, connectionId)`.** Owners and admins only. Overwrites the webhook-secret credential with a fresh 256-bit secret inside the write chain and returns it once; the old secret stops verifying immediately. The connection keeps its id, settings, and PRs (contracts v3).
- **`repositories(connectionId)`.** Repositories the connection has seen, by name: `{ repo, url, firstSeenAt, lastEventAt, pullRequestCount, openPullRequestCount }`. A row in the `repos` table is written on every PR write (webhook, manual link, refresh), so a repository stays listed after its PRs are gone; repositories known only from PRs stored before the table existed are backfilled from those PRs with `lastEventAt: null` (contracts v3).
- **`disconnect`** removes the credentials, the connection, its PRs, and its repository rows. **`updateSettings`** toggles `autoLinkPrs` and `mirrorCiAndMergeability`, and sets `statusOnAllMerged`, which must be an issue status or `null`.
- **Webhook ingress** at `POST /api/team/hooks/vcs/<connectionId>`. The body cap is 2 MiB. The provider verifies the signature: GitHub `X-Hub-Signature-256`, Gitea `X-Gitea-Signature`, Forgejo `X-Forgejo-Signature`, and GitLab `X-Gitlab-Token`.
  - `200 { status: 'accepted', pullRequestId }` after the upsert.
  - `200 { status: 'ignored' }` for other events.
  - `401` bad signature, `400` bad payload, `404` unknown connection, `413` too large, and `503` provider not installed.
- **Upsert and auto-link.** A PR keeps one deterministic id per connection, repository, and number. It is auto-linked through the contracts' `extractLinkedIssueKeys`:
  - Keys in the branch or the title link, in any case.
  - Keys after `close(s|d)`, `fix(es|ed)`, or `resolve(s|d)` in the body link.
  - A bare body mention does not link.
  - Auto-linking only adds links, and it never re-links an issue in `excludedIssueIds`.
- **Manual links.** `linkManually(principal, issueId, prUrl)` finds the PR by URL. A PR that no webhook has delivered yet is fetched through the provider. A manual link removes the issue from the exclusions. `unlink` adds the issue to the exclusions. Workspace members and agent runs of the workspace may link and unlink.
- **Refresh.** After each accepted webhook, a background `refresh(prId)` asks the provider for state, CI, mergeability, and line counts. Webhook values of `unknown` never overwrite mirrored ones.
- **Merge → status.** When a PR turns `merged`, each linked issue moves to `statusOnAllMerged` (default `done`) if all of its linked PRs that are not `closed` are merged. Issues already in a done or closed category are left alone.
- **Activity entries.** The service records `vcs.pr_linked`, `vcs.pr_unlinked`, `vcs.pr_state`, and `vcs.all_merged` through `teamBoard.recordActivity`.
- **Events.** `team/pull-request-changed`, emitted after every PR write.

`provider-kit` exports shared helpers for providers: header access, constant-time comparison, HMAC, JSON fetch with `TeamError` mapping, and CI combination.

## Model Experience

### Git host state

#### What the model sees

Nothing. This package adds no tools or prompts. PR state reaches models only through surfaces that render issue activity.

#### Token effect

Zero.

#### KV Cache effect

Independent.

## Known Limitations and Deferred Work

- Merge → status writes use the connecting admin as principal; the contracts have no system principal (CONTRACT-REQUESTS.md, WS-D).
- CI is refreshed only after a PR webhook or an explicit `refresh`. Standalone CI events such as `check_suite` and `pipeline` hooks are not consumed yet.
- There is no GitHub App installation flow; GitHub uses a PAT plus a repository webhook.
- The repository list only knows repositories that sent a PR event (or were manually linked); providers do not enumerate a token's repositories, and a webhook event that is not about a PR records nothing.
- `coAuthoredBy` and `showPrSidebar` are stored but consumed by other workstreams (backends/UI).
