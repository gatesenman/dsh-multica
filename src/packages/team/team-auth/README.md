# @deepseek-ai/dsh-team-auth

Team-plane identity for the `team` profile: users, sessions, personal/daemon/run tokens (`ctx.teamAuth`), workspaces with memberships and invitations (`ctx.teamWorkspaces`), the agent Access policy (`ctx.teamAccess`), and the auth HTTP routes under `/api/team/auth`.

**Owner:** workstream **WS-A**; see [PLAN](../../../docs/multica-alignment/PLAN.md). Implements the WS-A Service Definitions in `@deepseek-ai/dsh-team-contracts`.

## Use this package

Mount one row; the entry is a function plugin that mounts the three Services as child fibers and, once `ctx.webServer` exists, the routes:

```yaml
- id: team-auth
  name: '@deepseek-ai/dsh-team-auth'
  config:
    allowLocalOwner: true   # loopback-only POST /api/team/auth/local-owner (desktop / single-user)
```

`ctx.teamAuth`, `ctx.teamWorkspaces` need `ctx.storageDomain`; the domains `team_identity` and `team_workspaces` are routed to the sqlite backend by the `team-app` ws-a patch layer.

| Config | Default | Meaning |
|---|---|---|
| `sessionTtlMs` | 30 days | Browser session lifetime |
| `runTokenTtlMs` | 24 h | Run-token lifetime, clamped to ≤ 24 h |
| `magicLinkTtlMs` | 15 min | One-time login link lifetime |
| `localOwnerEmail` / `localOwnerName` | `owner@local.dsh.dev` / `Local Owner` | Identity created by `ensureLocalOwner()` |
| `publicUrl` | `http://127.0.0.1:3080` | Base URL printed in logged login links |
| `allowLocalOwner` | `true` | Serve the loopback-only local-owner bootstrap route |

### Behavior

- **Tokens.** Secrets are 32 random bytes behind a family prefix (`dshs_` session, `dshp_` PAT, `dshd_` daemon, `dshr_` run, `dshm_` magic link). Only SHA-256 hashes are stored; the stored record — never the prefix — decides the principal. `authenticate()` reads `Authorization: Bearer` first, then the `dsh_team_session` cookie.
- **Run tokens** bind agent + run + workspace and expire after at most 24 h; `revokeRunToken(runId)` removes every token of the run.
- **Passwords** use scrypt with a per-user salt; unknown accounts still pay the hash cost. Magic links are single-use and only logged (no mail transport).
- **Roles** govern settings and membership only: owners and admins invite, edit settings, and manage members; only owners grant, change, or remove the owner role; a workspace always keeps at least one owner (checks and writes are serialized, so concurrent demotions cannot remove the last owner). Members may leave.
- **Access** (`canRunAgent`): `owner-only` → the agent owner; `workspace` → any member; `members` → owner or listed users. Owner/admin never bypass it. An `agent-run` principal carries its own agent owner's Access (through the optional `ctx.teamAgents`); daemons never run agents. Private runtimes serve only their owner.

### Routes (`/api/team/auth`)

`POST /login`, `POST /logout`, `POST /magic-link` (always 202), `GET|POST /magic-link/consume`, `POST /local-owner` (loopback only), `GET /me`, `GET|POST /tokens`, `DELETE /tokens/:id`, `POST /daemon-tokens`. Errors use `{ error: { code, message } }` with the `TeamError` → HTTP mapping. The session cookie is `HttpOnly; SameSite=Lax; Path=/api/team`, plus `Secure` when the web server listens over HTTPS.

## Model Experience

### Identity services

#### What the model sees

Nothing. The package registers no tools or prompts and appends no session events.

#### Token effect

Zero.

#### KV Cache effect

Independent: nothing here enters a model request.

## Known Limitations and Deferred Work

- Login, magic-link, and invitation operations are part of the contract since v2 (`TeamAuthExtension`/`TeamWorkspaceExtension` remain as deprecated aliases). `listApiTokens` is still package-local.
- No rate limiting on `/login` and `/magic-link`; no mail transport (links are logged); no SSO/OIDC.
- Token and membership lookups scan in-memory tables; fine at team scale, not indexed.
- Notification preferences and workspace archive/delete are not implemented.
