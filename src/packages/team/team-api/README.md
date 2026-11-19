# @deepseek-ai/dsh-team-api

REST + SSE surface of the team plane, mounted on `ctx.webServer` at `/api/team/v1`.

**Owner:** workstream **WS-F**; see [PLAN](../../../docs/multica-alignment/PLAN.md).

## Use this package

Mount the plugin in a profile that provides `webServer` (the `team` profile does, through `ws-f.patch.yml`):

```yaml
- id: team-api
  name: '@deepseek-ai/dsh-team-api'
  config:
    localOwner: false      # true only for single-user desktop: loopback/no-credential and Web-operator requests act as the local owner
    maxBodyBytes: 1048576
    heartbeatMs: 25000
```

Every route reads the `ctx.team*` Service Definitions from `@deepseek-ai/dsh-team-contracts` and nothing else.
Services are resolved per request (`ctx.get`), so a missing provider answers `503 unavailable` on its routes while
`GET /health` keeps answering (and reports which services are present).

### Conventions

- **Auth.** `teamAuth.authenticate(headers)` (cookie, `Authorization: Bearer`, run token). Every route except `/health`
  requires a principal (`401` + `WWW-Authenticate`).
- **Workspace scoping.** Every entity route lives under `/workspaces/:ws/...`; the handler checks existence (`404`) and
  membership (`403`) before the route runs, and every entity read is checked against `:ws`. An agent-run token is a member of
  the one workspace it was minted for and cannot use member-only routes (inbox, chats, membership).
- **Agent Access.** Run-triggering routes (assign, rerun, chat, retry, mention) answer `403 forbidden` when
  `teamAccess.canRunAgent` refuses; owner/admin roles never bypass Access.
- **Errors.** `{ error: { code, message } }`; `TeamError.code` → `invalid 400`, `unauthenticated 401`, `forbidden 403`,
  `not_found 404`, `conflict 409`, `rate_limited 429`, `unavailable 503`; anything else is `500 internal` (logged).
- **Pagination.** List routes return `{ items, nextCursor }` and accept `?limit=` (1–200, default 50) and `?cursor=`.
  Cursors are opaque.
- **CSRF.** Mutating requests carrying an `Origin` header must name the request's own host.
- **Bodies.** `application/json`, validated with zod (`400 invalid` names the first failing path), capped at `maxBodyBytes`.

### Server-sent events

`GET /api/team/v1/events[?workspaceId=]` streams `team/*` events as SSE frames (`event: team/issue-created`,
`data: {...}`). Membership is evaluated **at send time** for every frame: workspace events reach members only; inbox
items and private-chat messages reach their user only; agent changes reach principals whose Access lets them see the
agent. A `: ping` comment keeps idle proxies open.

### Routes

See `src/routes.ts` (`TEAM_ROUTES`); the route contract test (`tests/routes.spec.ts`) fails when a route has no sample.

## Tests

- `tests/routes.spec.ts` — every route: 401 without auth, 403 for a non-member, documented success status for a member.
- `tests/access.spec.ts` — Agent Access 403s, error mapping, pagination, CSRF/body guards, local-owner mode.
- `tests/sse.spec.ts` — membership filtering of the event stream.
- `tests/loader-composition.spec.ts` — real Loader + real webserver + fakes; disposal removes the route.

`tests/fakes` holds in-memory implementations of every team service (used until the real WS-A…E providers land).

## Known Limitations and Deferred Work

- Autopilot triggers are sent as contract `AutopilotTriggerDraft`s; the autopilot service mints trigger ids and webhook tokens (contracts v2). A `signingSecretRef` in a draft is ignored — use `PUT …/triggers/:trigger/signing-secret`.
- The schedule preview calls the contract `TeamAutopilotService.previewSchedule` (contracts v2).
- Contracts v3 routes: `POST …/vcs/connections/:connection/webhook/rotate` → `{ webhookUrl, webhookSecret }` (owner/admin),
  `GET …/vcs/connections/:connection/repositories`, `GET …/channels/:installation/bindings` (all rows for owners/admins,
  own rows for members), `agentId` on `PATCH …/channels/:installation` (with or instead of `enabled`), and `projectId`
  (or `null`) on `PATCH …/chats/:chat`. `tests/integrations-v3.spec.ts` covers their Access and behavior.
