# DSH × Multica capability alignment — Phase 1 plan

Status: Phase 1 (import + build + gap analysis + work breakdown). Branch `multica-alignment`, local only.

Sources read, not assumed:
- **dsh**: this repository at `d743267388` (v0.2.1-alpha.2): `packages/README.md`, the group READMEs, `packages/AGENTS.md`, `docs/cookbook/adding-a-package.md`, `packages/boot/app-boot/src/profile.ts`, `packages/bundle/*/cordis.patch.yml`, and the READMEs for schedule, webhook, webhook-github, agent-team, subagent, workspace, storage, and api.
- **Multica**: `github.com/multica-ai/multica` at `10a7e519` (2026-10-09), cloned to `/workspace/multica-ref`. Read `README.md`, `LICENSE`, `CLI_AND_DAEMON.md`, `apps/docs/content/docs/*.mdx` (concepts, how-multica-works, agents, squads, tasks/runs, daemon-runtimes, autopilots, issues, skills, members-roles, workspaces, vcs-integration, github-integration, channels, chat, providers, inbox, projects, mentioning-agents, and security-model), `server/migrations` (table inventory), and `server/internal/daemon/dsh_profile.go`.

> **License boundary (important).** Multica uses the *Multica License*: Apache-2.0 plus extra conditions on hosted use, UI branding, and attribution. This fork is MIT. **Do not copy Multica source, UI code, assets, or schema text into this repo.** We use Multica only as a **feature reference** and build a clean-room implementation in dsh's own idioms. Each workstream must follow this rule. We also avoid the "Multica" name and logo in product surfaces. Our feature family is called the **team plane** (`@deepseek-ai/dsh-team-*`).

---

## 1. What Multica actually is (verified)

Multica is a Go server (Chi, WebSocket, sqlc) on PostgreSQL 17. It has a Next.js web app, an Electron desktop app, and an Expo mobile app. A **local agent daemon** claims runs and spawns agent CLIs. Its core objects are: **Workspace** → Issues, Projects, Members(owner/admin/member), Agents, Squads, Skills, Runtimes, Autopilots, and Inbox. Every trigger creates a **Run**. Triggers are assignment, @mention, reply, chat, and autopilot. A runtime (machine × CLI) claims the run, executes it locally, and streams the execution log. Results are written back to the issue or chat.

Facts that matter for the design:
- **Run states:** `deferred`, `queued`, `dispatched`, `waiting_local_directory`, `running`, `completed`, `failed`, and `cancelled`. Transient faults retry automatically (2 attempts by default). Failure reasons are typed: platform reasons plus `agent_error.*`. The daemon heartbeats every 15 s and is marked offline after about 3 min. A dispatched run times out after 5 min. Concurrency defaults to 20 per daemon and 6 per agent.
- **Daemon API:** `register`, `heartbeat`, `tasks/claim`, a `ws` push channel, and `deregister`. Each run gets a run-scoped token plus env vars (`MULTICA_TOKEN`, `_TASK_ID`, `_AGENT_ID`, `_WORKSPACE_ID`, `_SERVER_URL`). Skills are written into each CLI's skill directory (`.claude/skills`, `.dsh/skills`, …).
- **Backends:** 26 agent CLIs, including `dsh` itself, which Multica drives via `dsh --profile multica --stdio`. Multica's bridge bundle for that profile is not published yet (`dsh_profile.go`).
- **Squads:** when a squad is assigned, only the leader agent wakes up. The leader gets a system-managed protocol, a roster with exact mention links, and the squad instructions. It delegates with `[@Name](mention://agent/<id>)` and stops. Re-trigger rules and deduplication prevent loops.
- **Autopilots:** a runbook, an assignee (agent or squad), and a mode (`create_issue` or `run_only`). Triggers are cron + IANA time zone, or a webhook. Webhooks have a URL token, an optional HMAC signature, `Idempotency-Key`, event filters, delivery records, and replay. An autopilot auto-pauses at a ≥90% failure rate.
- **Git hosts:** GitHub App, GitLab, Gitea, and Forgejo. PRs are auto-linked by issue key in the branch or title, or after a closing keyword. Each PR card shows CI status and mergeability. A merge can set the issue status. Integrations are read-only toward the Git host.
- **IM:** Slack (Socket Mode), Feishu/Lark (long connection), DingTalk (Stream), WeCom (long connection), and Telegram (long poll). There is one bot per agent. Supported commands are `/issue`, `/new`, and `/clear`. Sessions are isolated per chat or thread.
- **Roles:** `owner`, `admin`, and `member` govern workspace settings only. Running an agent is governed by **agent Access**: owner-only, the whole workspace, or specific people. Admins cannot bypass Access.
- **Security model:** Multica does no sandboxing ("put a boundary around the daemon"). **dsh is stronger here** (bwrap, Landlock, Seatbelt, and permission presets). We keep dsh's sandbox on by default for dsh-backed runs.

## 2. dsh architecture recap (from the source)

- **Everything is a Cordis plugin.** Packages export a `Service` subclass, or `name`/`inject`/`Config`/`apply`. Each capability is split into a Service Definition, a Provider, and a Consumer (for example `subagent` / `subagent-codex` / `tool-subagent`).
- **Profiles** are stacks of bundle patch layers (`dsh.bundle.patch` in `package.json`), defined in `packages/boot/app-boot/src/profile.ts`: `web`=[base, web-app], `headless`, `sdk`, `sdk-minimal`, and `acp`. A bundle can declare **several patch files**. We use that to give each workstream its own conflict-free patch file.
- **Host** (Node) owns Agents, Sessions, storage, the web server, and the Typert RPC gateway (`packages/api/*`). The **Client** (browser) is `ui-*` plugins over `packages/client/*`.
- **Reusable building blocks:**
  - `core/agent` + `agent-loop`: sessions, follow-up, and steering.
  - `session-persistence-jsonl`: durable transcripts.
  - `storage` + `storage-sqlite` + `storage-domain`: schema-validated KV domains with change events.
  - `workspace`: a directory registry.
  - `schedule`: cron/daily/weekly scheduling with durable delivery.
  - `experimental/webhook` + `webhook-github`: signed ingress that creates a Session.
  - `subagent-claude-code`, `subagent-codex`, `subagent-acp`, `subagent-dsh-sdk`: drivers for out-of-process agents.
  - `experimental/agent-team`: Lead, teammates, inbox, and a CAS task board inside one session.
  - `skill` / `skill-filesystem`: SKILL.md catalogs.
  - `mcp-client`, `credentials` (secret references), `sandbox`, `ssh` (remote fs/subprocess), `experimental/worktree`, `jobs`, `host/webserver`, `api/gateway`, `sdk` (JSON-RPC stdio), and `acp`.
  - `apps/desktop` (Electron) and `apps/cli`.
- **What dsh does not have:** a multi-user or tenant model, authentication, a server-side work graph, a cross-process run queue, or a daemon.

## 3. Capability gap matrix

Legend: ✅ present · 🟡 partial · ❌ missing

| # | Multica capability (verified) | dsh today | Status | How to build it the dsh way | WS |
|---|---|---|---|---|---|
| 1 | Workspaces (tenant boundary, slug, issue prefix, shared context) | `dsh-workspace` is a *directory* registry, not a tenant | ❌ | `team-auth` provides `ctx.teamWorkspaces` on the storage domains `team_identity` / `team_workspaces`. Shared context is injected by the dispatch prompt renderer. | A |
| 2 | Members, roles (owner/admin/member), invitations | Single local user, no auth | ❌ | `team-auth`: users, sessions, PATs, an auth hook on `ctx.webServer`, and a local-owner bootstrap for desktop/single-user use | A |
| 3 | Agent Access scopes (owner-only / workspace / specific) | n/a | ❌ | `ctx.teamAccess`, a pure policy called *inside* every mutating operation | A |
| 4 | Issues, board (statuses, priority, labels, custom props, sub-issues), projects with resources, activity timeline | `agent-team` task board (per session, CAS) | 🟡 concept only | `team-board`: a storage domain `team_board` with CAS updates (pattern taken from agent-team), events `team/issue-*` | A |
| 5 | Comments, threads, `/note`, @mentions (`mention://` links) | none | ❌ | `team-board` stores comments and parses mentions with the contract `parseMentions` | A |
| 6 | Inbox and subscriptions for humans | none | ❌ | `team-board` subscribes to `team/*` events and writes inbox items | A |
| 7 | Agents as teammates (name, avatar, instructions, provider, runtime, model, thinking, skills, MCP, env, concurrency, archive) | `agent-preset` (per-session composition), `agent-team` named teammates | 🟡 | `team-agents`: a durable roster. A `dsh`-provider agent compiles to an agent-preset revision plus system prompt at run time. | B |
| 8 | Run queue and lifecycle (8 states, retries, failure taxonomy, cancel, retry, steer) | `jobs` (in-session), `llm-retry`, agent steering | 🟡 primitives only | `team-runs`: a durable queue on storage-domain (sqlite) with a transition table from contracts, atomic claim, per-agent and per-runtime concurrency, and auto-retry | B |
| 9 | Triggers: assignment, mention, reply routing, comment coalescing, chat, dedup | webhook→session creation | ❌ | `team-dispatch` subscribes to board events and enqueues runs. Chat is `ctx.teamChat`. | B |
| 10 | Squads (leader protocol, roster, re-trigger rules) | `agent-team` (Lead + teammates in one process) | 🟡 | `team-agents` stores squads. `team-dispatch` renders the leader protocol and roster and applies the re-trigger table. | B |
| 11 | Skills: workspace store, import (archive, URL), refresh, attach to agents, materialize per backend | `skill`, `skill-filesystem`, `tool-skill` (SKILL.md, `/name`) | 🟡 / ✅ engine | `team-agents` owns the skill store. `team-daemon` materializes skills into `.dsh/skills`, `.claude/skills`, and the other backends' dirs. | B, C |
| 12 | Runtimes and daemon (register, heartbeat, claim, WS push, offline detection, private/public, custom profiles) | `ssh` remote fs/subprocess, `sdk` stdio | ❌ | `team-runtime` (Host gateway, `ctx.teamRuntimes`) plus `team-daemon` (new `team-daemon` profile) using the contract daemon protocol | C |
| 13 | ~26 agent CLIs as backends | `subagent-claude-code`, `subagent-codex`, `subagent-acp` (any ACP CLI), `subagent-dsh-sdk` | 🟡 (4 drivers) | `team-backend-dsh` (in-process Agent, sandboxed) and `team-backend-cli`, which reuses the subagent drivers plus stream-json/ACP adapters for cursor-agent, copilot, gemini, opencode, kimi, qwen, and grok | C |
| 14 | Execution log / transcript, live chip, usage and cost | Session log, trajectory UI, `token-meter`, `session-stats` | 🟡 | `RunEvent` stream from contracts. dsh-backed runs link directly to their dsh Session, so the existing trajectory UI is reused. | C, F |
| 15 | Autopilots: cron + time zone, webhook (token, HMAC, idempotency, filters), create-issue / run-only, history, replay, auto-pause | `schedule` (cron/daily/weekly, session-bound), `webhook` + `webhook-github` | 🟡 | `team-autopilot` reuses the `schedule` cron helpers (`parseCronInput`, `resolveCronOccurrence`) and `ctx.webServer` routes, and adds idempotency and delivery records | D |
| 16 | Git hosts: GitHub, GitLab, Gitea, Forgejo; PR auto-link; CI and mergeability; merge→status; Co-authored-by | `webhook-github` (HMAC ingress), `worktree` | 🟡 ingress only | `team-vcs` (registry + linking engine with the contract `extractLinkedIssueKeys`) and `team-vcs-{github,gitlab,gitea}` providers | D |
| 17 | IM: Slack, Feishu/Lark, DingTalk, WeCom, Telegram; `/issue`, `/new`, `/clear`; per-thread sessions | none | ❌ | `team-channels` (binding + commands) and `team-channel-*` providers, each owning its long connection | E |
| 18 | Chat with agents (private, multi-turn, attach project context) | dsh *is* a chat app (sessions, attachments, steering) | ✅ engine / ❌ team semantics | `ctx.teamChat` (WS-B). The run executes as a dsh session that continues via `backendSessionRef`. | B |
| 19 | Web UI: board, issue detail, agents, squads, runtimes, autopilots, inbox, settings | Rich web client (React, slots, ui-* plugins) | 🟡 shell only | New `packages/client/ui-team-*` plugins in the existing client shell | F |
| 20 | Desktop app (auto-starts the local daemon) | `apps/desktop` (Electron around Web) | 🟡 | The `team` profile mounts an embedded local daemon, so Desktop + `team` = Multica-desktop parity | C, F |
| 21 | CLI and REST API, PATs, agents drive the platform via CLI | `dsh` CLI, SDK JSON-RPC, ACP, Typert remote | 🟡 | `team-api` (REST `/api/team/v1` + SSE) and `team-cli` (`dsh-team` bin, also used by agents through `DSH_TEAM_TOKEN`) | F |
| 22 | Self-hosting: Docker Compose, Helm | none (local install) | ❌ | `deploy/team/` with Dockerfile, compose, and a Helm chart running `dsh --profile team` with a persistent volume | F |
| 23 | Mobile app | none | ❌ | **Deferred.** The web UI should be responsive. | — |
| 24 | Security boundary | Sandbox (bwrap/Landlock/Seatbelt), permission presets, credentials refs | ✅ (stronger) | Keep it. CLI backends run unsandboxed like Multica's, but default to an optional dsh sandbox wrapper. | C |
| 25 | MCP per agent | `mcp-client` | ✅ | Pass `AgentDefinition.mcpServers` to the backend | C |
| 26 | Multica plugin system, Composio, billing/seats | Cordis plugins already | n/a | Out of scope | — |

**Summary:** 3 present (skills engine, MCP, security), 11 partial (the primitives exist and need a team-plane layer), 11 missing, 1 deferred (mobile), and 1 out of scope. The biggest new subsystems are the **run queue + daemon** (C/B), **multi-user identity/Access** (A), the **work graph** (A), and **integrations** (D/E). The UI (F) is the largest by volume.

## 4. Target architecture

```
 Browser / Desktop (Electron) ──► dsh Host  (`dsh --profile team` = base + web-app + team-app)
   ui-team-* client plugins         ├─ team-auth      ctx.teamAuth / teamWorkspaces / teamAccess   (WS-A)
                                    ├─ team-board     ctx.teamBoard                                (WS-A)
 dsh-team CLI / REST clients ──►    ├─ team-agents    ctx.teamAgents                               (WS-B)
   /api/team/v1 + SSE (team-api)    ├─ team-runs      ctx.teamRuns   (durable queue)               (WS-B)
                                    ├─ team-dispatch  ctx.teamDispatch / teamChat                  (WS-B)
 Git hosts ──webhooks──►            ├─ team-vcs(+providers), team-autopilot                        (WS-D)
 Slack/Lark/DingTalk/WeCom/TG ◄──►  ├─ team-channels(+providers)                                   (WS-E)
                                    ├─ team-runtime   ctx.teamRuntimes  (daemon gateway WS/HTTP)   (WS-C)
                                    └─ existing dsh: agents, sessions, storage-sqlite, webserver, credentials, schedule
                                                   ▲  daemon protocol (contracts/runtime.ts)
                                                   │
 Runtime machine: `dsh --profile team-daemon` ─────┘  team-daemon ctx.teamBackends
                                                       ├─ team-backend-dsh  (in-process dsh Agent, sandboxed)
                                                       └─ team-backend-cli  (claude, codex, cursor-agent, copilot, gemini, opencode, ACP…)
```

Design rules:
1. **Contracts first.** `@deepseek-ai/dsh-team-contracts` (committed now) holds ids, zod schemas, the daemon protocol, `TeamEvents`, Context keys, and the Service Definitions. Each workstream implements one or more interfaces and consumes the others **only through `ctx.<key>`** (use `ctx.get('teamX')` for optional ones). Tests use in-memory fakes of the other services.
2. **Storage:** each service declares its own `defineDomain(...)` (`team_identity`, `team_workspaces`, `team_board`, `team_agents`, `team_runs`, `team_chat`, `team_dispatch`, `team_runtime`, `team_autopilot`, `team_vcs`, `team_channels`; storage unit names allow `[a-z0-9_]` only) on the `sqlite` backend, routed by the shared rows in `patches/ws-a.patch.yml`. The Host is the single writer. A Postgres backend is future work behind the `storage` backend seam.
3. **Events** are emitted only at the commit point (`team/*` in `contracts/events.ts`). The SSE endpoint in `team-api` fans them out to browsers.
4. **One process for single-user mode.** The `team` profile also mounts `team-daemon` in *embedded* mode. That registers the local machine as a runtime over an in-process transport, so `dsh --profile team` alone gives the full loop, like Multica Desktop.
5. **dsh as the first-class backend.** A `dsh`-provider run creates a normal dsh Session (same pattern as `dsh-webhook`), with cwd set to the run workdir. That gives the transcript, steering, sandbox, and session UI for free. `backendSessionRef` = SessionId.
6. **Secrets:** contracts only carry credential *names*. Values live in `ctx.credentials` (`credentials-local`).
7. **Profiles:** `team` and `team-daemon` are added to `PROFILE_TEMPLATES` now (Phase 1). Bundle `@deepseek-ai/dsh-team-app` declares six patch files, one per workstream (`patches/ws-a.patch.yml` … `ws-f.patch.yml`). Each workstream edits only its own file.

## 5. Workstreams

Shared rules for every workstream:
- Work in `/workspace/dsh-multica` on the box, branch `multica-alignment` (or a sub-branch `ws-x/...` merged back locally). **Never push and never open PRs.**
- Use Node ≥ 22.19: `export PATH=/workspace/.tools/node-v22.20.0-linux-x64/bin:$PATH`.
- **Touch only the dirs you own.** Don't edit `packages/team/team-contracts`. If a contract must change, add a proposal to `docs/multica-alignment/CONTRACT-REQUESTS.md` (append-only, your WS section) and code against a local extension type until the integrator merges it.
- **Allowed shared edits:** adding deps to your own `package.json`, then re-running `pnpm install`. On `pnpm-lock.yaml` conflicts, re-run `pnpm install`; never hand-merge the lockfile.
- **Package conventions:** follow `packages/AGENTS.md`. Service classes are the default export. Tests go in `tests/`. At least one REAL-composition Loader test per product-visible plugin. Registry contributions need disposal (HMR-safety) tests.
- **Gates per WS:** `pnpm exec tsc -b packages/team/<pkg>` for each owned package, `pnpm exec vitest run packages/team/<pkg>`, and finally `pnpm run build` stays green.
- **Clean-room rule:** do not copy Multica code or UI.

### WS-A — Identity, workspaces, Access, and the work graph
- **Owns:** `packages/team/team-auth`, `packages/team/team-board`, `packages/bundle/team-app/patches/ws-a.patch.yml`
- **Implements:** `TeamAuthService`, `TeamWorkspaceService`, `TeamAccessPolicy`, `TeamBoardService`
- **Scope:**
  - Users; password + magic-link-ready login (no email sending required — log the link); HTTP-only session cookie; PATs; daemon tokens; run tokens (≤24 h, bound to agent + run).
  - Auth routes at `/api/team/auth/*`.
  - Workspaces (slug, issue prefix, context), memberships, invitations, and role rules (always keep at least one owner; only owners touch owner).
  - Agent Access decisions.
  - Issues with per-workspace numbering, statuses and categories, priority, assignee, labels, custom properties, parent/sub-issues, and fractional board positions.
  - Projects with resources and progress; comments with threads, `/note`, and parsed mentions; activity timeline; subscriptions (auto-subscribe rules); inbox (member-only, merged per issue, auto-archive on hand-back statuses).
- **Depends on:** contracts; `storage-domain` and `storage-sqlite`; `credentials`; `host-webserver`.
- **Acceptance:**
  - Unit tests for role matrix and Access (admin can't run an owner-only agent).
  - Issue numbering is monotonic under concurrency.
  - CAS conflict on a stale update.
  - Mention parse → `Comment.mentions`.
  - Inbox auto-subscribe and merge.
  - A Loader composition test boots `base + team-app(ws-a)` with sqlite, creates a workspace and issue, restarts, and the data persists.
  - Events are emitted only after the write completes.

### WS-B — Agents, squads, skills, run queue, dispatch, chat
- **Owns:** `packages/team/team-agents`, `packages/team/team-runs`, `packages/team/team-dispatch`, `patches/ws-b.patch.yml`
- **Implements:** `TeamAgentDirectory`, `TeamRunQueue`, `TeamDispatcher`, `TeamChatService`
- **Scope:**
  - Agent CRUD with archive (cancels runs); squads; the skill store with `.skill`/zip/URL import and refresh.
  - Durable queue with the `RUN_TRANSITIONS` table, atomic `claim` honoring per-agent and per-runtime concurrency, dedup and coalescing (one queued run per agent+issue), auto-retry for `AUTO_RETRYABLE_REASONS` up to `maxAttempts`, queued-expiry rules, and a failed run moving the issue `in_progress→todo` when nothing else is active.
  - Dispatcher:
    - Assignment (not in backlog).
    - @mention to an agent or squad.
    - Reply routing.
    - `@all` and `/note` suppression.
    - Squad leader runs with a system-managed protocol, roster (via `renderMention`), and squad instructions, plus the leader re-trigger table and self-loop guard.
    - `previewCommentTriggers`.
    - `buildAssignment`: renders workspace context, project, issue, comments, skills, and workdir hint.
    - `writeBack`: agent comment, status `in_review`/`in_progress`, chat message, autopilot run record.
  - Chat sessions with `/clear` context boundary.
- **Depends on:** contracts; `ctx.teamBoard`, `ctx.teamAccess`, `ctx.teamAuth.issueRunToken` (use fakes in tests); storage.
- **Acceptance:**
  - Table-driven tests for every transition, claim concurrency, dedup, and retry ceilings.
  - Squad scenario: assign to squad → leader run only; leader comment mentioning member → member run; member progress comment without mention → leader re-run; leader self-comment → no run.
  - Chat send → run; `/clear` hides earlier messages from the rendered prompt.
  - Loader composition test with fake board/auth.

### WS-C — Runtimes, daemon, and execution backends
- **Owns:** `packages/team/team-runtime`, `packages/team/team-daemon`, `packages/team/team-backend-dsh`, `packages/team/team-backend-cli`, `packages/bundle/team-daemon-app`, `patches/ws-c.patch.yml`
- **Implements:** `TeamRuntimeRegistry` (Host), `TeamBackendRegistry` + `TeamRunBackend`s (daemon)
- **Scope:**
  - Host gateway at `/api/team/daemon/ws` (+ HTTP fallback) speaking `DaemonRequest`/`DaemonNotification`, authenticated by daemon tokens (`ctx.teamAuth`).
  - Runtime records per machine × backend × workspace; heartbeats; online/unstable/offline state (`RUNTIME_TIMING`); `runs.available` push; cancel and steer forwarding; private/public visibility.
  - Daemon: CLI detection, per-run workdir under `~/dsh_team_workspaces/<ws>/<run>` with directory locks (`waiting_local_directory`), git checkout for project resources, skill materialization per backend, env injection (`RUN_ENV`), concurrency slots, reclaim after restart (`runtime_recovery`).
  - Embedded mode inside the `team` profile.
  - `team-backend-dsh`: creates a dsh Agent Session (pattern from `experimental/webhook`), maps session events → `RunEvent`, supports steering, keeps the sandbox on.
  - `team-backend-cli`: Claude Code (reuse the `subagent-claude-code` driver), Codex (`subagent-codex` app-server), generic ACP (`subagent-acp`) for gemini/kimi/qwen/opencode, and stream-json adapters for cursor-agent/copilot. Error classification → `agent_error.*`.
- **Depends on:** contracts; `ctx.teamRuns` + `ctx.teamDispatch.buildAssignment` + `ctx.teamAuth` on the Host (fakes in tests); existing subagent and sandbox packages.
- **Acceptance:**
  - Protocol conformance tests (zod round-trip).
  - Fake-clock heartbeat/offline tests.
  - Two daemons claiming concurrently never double-claim.
  - Cancel reaches the process.
  - E2E with `packages/test-support/llm-mock-server`: `dsh --profile team` with an embedded daemon runs a `dsh`-provider agent to `completed`, with events streamed.
  - CLI backends tested against fake executables on PATH that emit recorded stream-json/ACP.

### WS-D — Autopilots and Git host integrations
- **Owns:** `packages/team/team-autopilot`, `packages/team/team-vcs`, `packages/team/team-vcs-github`, `packages/team/team-vcs-gitlab`, `packages/team/team-vcs-gitea`, `patches/ws-d.patch.yml`
- **Implements:** `TeamAutopilotService`, `TeamVcsService`, `TeamVcsProvider` ×3
- **Scope:**
  - Autopilots: CRUD, collaborators, cron + IANA time zone with next-run preview (reuse `@deepseek-ai/dsh-schedule` cron helpers).
  - Webhook ingress at `/api/team/hooks/autopilot/<token>`: 256 KiB cap, hashed token, rotate, optional HMAC, `Idempotency-Key` and `X-GitHub-Delivery` dedup, event/action inference order, filters, the 200 accepted/skipped/ignored/duplicate response contract, delivery records, replay.
  - Modes: `create_issue` (via `ctx.teamBoard`) and `run_only` (via `ctx.teamRuns`, skipped if the runtime is offline). Auto-pause at ≥50 runs and ≥90% failures over 7 days. Run now.
  - VCS: connect (verify token, generate webhook secret, store credentials via `ctx.credentials`), `/api/team/hooks/vcs/<connectionId>` with provider signature verification (GitHub `X-Hub-Signature-256`, Gitea/Forgejo `X-Gitea-Signature`, GitLab `X-Gitlab-Token`), PR upsert, auto-link via `extractLinkedIssueKeys` (respect exclusions), manual link/unlink, CI + mergeability refresh, all-merged → status, activity entries.
  - GitHub may start with PAT + webhook; a GitHub App is optional.
- **Depends on:** contracts; `ctx.teamBoard`, `ctx.teamRuns`, `ctx.teamAgents`, `ctx.teamAccess`, `ctx.credentials`, `ctx.webServer`.
- **Acceptance:**
  - Cron next-runs across DST in `Asia/Shanghai` and `America/New_York`.
  - Webhook status-code matrix tests, including idempotency.
  - Signature tests per provider with recorded fixtures (no network).
  - Linking rules (branch/title/closing keyword, not bare mentions).
  - Merge → status move.
  - Loader composition test.

### WS-E — IM channels
- **Owns:** `packages/team/team-channels`, `packages/team/team-channel-{slack,lark,dingtalk,wecom,telegram}`, `patches/ws-e.patch.yml`
- **Implements:** `TeamChannelService`, `TeamChannelProvider` ×5
- **Scope:**
  - Installations (one bot ↔ one agent, secrets via `ctx.credentials`) and an external-user ↔ workspace-user binding flow (one-time code).
  - Inbound pipeline: verify → only DMs or bot-mentions → membership check → `parseChannelCommand`:
    - `/issue` creates an issue via `ctx.teamBoard`.
    - `/new` creates a new chat and rebinds.
    - `/clear` calls `ctx.teamChat.clearContext`.
    - Anything else becomes `ctx.teamChat.send`.
  - Replies on `team/run-changed` and `team/chat-message`, back to the same DM or thread.
  - Session isolation per chat, thread, or topic.
  - Transports: Slack Socket Mode, Lark long connection (WebSocket), DingTalk Stream, WeCom smart-bot long connection, Telegram `getUpdates` long polling (webhook mode optional on `/api/team/hooks/channel/<id>`). Text first; attachments are deferred, except Telegram if easy.
- **Depends on:** contracts; `ctx.teamChat`, `ctx.teamBoard`, `ctx.teamWorkspaces`, `ctx.credentials`.
- **Acceptance:**
  - Provider adapters tested against recorded payload fixtures and a fake socket/HTTP server (no real tokens in CI).
  - Command parsing, mention filtering, and thread isolation tests.
  - End-to-end with fake chat/board services: DM → run → reply posted to the same conversation.
  - Live smoke script per provider gated by env vars and documented.

### WS-F — Surfaces: REST/SSE API, CLI, Web UI, Desktop, self-hosting
- **Owns:**
  - `packages/team/team-api` and `packages/team/team-cli`
  - new client packages `packages/client/ui-team-*` (plus their `tsconfig.client.json` references, F-only)
  - `deploy/team/**`
  - `patches/ws-f.patch.yml`
  - `docs/user/guide/team-*.md`
- **Implements:** REST under `/api/team/v1` over the `ctx.team*` interfaces, mapping `TeamError` codes to HTTP, plus cursor pagination; SSE `/api/team/v1/events`.
- **CLI:** `dsh-team` bin: `login`, `workspace`, `issue` (create/list/view/comment/assign/status/rerun), `agent`, `squad`, `skill import`, `runtime`, `run` (logs/cancel/retry), `autopilot`, `daemon start` (delegates to `dsh --profile team-daemon`). `--output json`. Reads `DSH_TEAM_TOKEN`/`DSH_TEAM_SERVER_URL` so agents can drive the platform.
- **Web UI client plugins:**
  - Workspace switcher.
  - Board (kanban + list, drag to reorder/status).
  - Issue detail: description, comments with mention composer + trigger preview, activity, execution log with live runs and transcript, PR cards.
  - Projects; Agents (create/edit, Access, model picker from runtime models); Squads; Skills; Runtimes; Autopilots (schedule editor with next-run preview, webhook URL reveal/rotate, history); Inbox; Chat (reuse the existing ui-chat/ui-conversation where possible); Settings (members/roles, Code integrations, Channels).
- **Desktop:** works by running the `team` profile (embedded daemon).
- **Deploy:** multi-stage `Dockerfile` (`pnpm install && pnpm run build`, run `dsh --profile team` bound to `0.0.0.0` behind TLS, volume for the dsh home/sqlite), `docker-compose.yml` (team server + optional daemon container), Helm chart (Deployment + PVC + Ingress + Secret).
- **Depends on:** all service interfaces through contracts only. Develop against in-memory fakes in `team-api/tests/fakes` until the real services land.
- **Acceptance:**
  - API contract tests for every route with fakes (auth required, 403 on Access).
  - SSE filtering by workspace membership.
  - CLI snapshot tests for `--help` and JSON output.
  - Web e2e (existing vitest/web e2e harness) for create issue → assign agent → run appears.
  - `docker compose up` boots and serves `/api/team/v1/health` (documented smoke).

### Integration order (after the parallel phase)
1. A + B merge first (data and orchestration).
2. Then C, to close the loop: assign → run → write back.
3. Then D, E, and F against the real services.

The integrator owns `team-contracts`, `CONTRACT-REQUESTS.md`, and `packages/boot/app-boot/src/profile.ts`.

## 6. External services and keys needed for the full implementation

- **LLM:** a `DEEPSEEK_API_KEY` (or another dsh LLM provider credential) for dsh-backed agents. Tests use `llm-mock-server`.
- **Agent CLIs on runtime machines:** installed and logged in, each with its own account or API key: Claude Code (Anthropic), Codex (OpenAI), Cursor Agent (Cursor), Copilot CLI (GitHub Copilot subscription), Gemini CLI (Google), plus optional OpenCode, Kimi, Qwen, and Grok.
- **GitHub:** a PAT or GitHub App (app id, private key, webhook secret) and a test repo. **GitLab:** `read_api` token + webhook. **Gitea/Forgejo:** instance URL + token + webhook secret.
- **Slack:** an app with Socket Mode (app-level token `xapp-` + bot token `xoxb-`).
- **Feishu/Lark:** App ID + App Secret, with event subscription over a long connection.
- **DingTalk:** an internal app with a Stream-mode robot (AppKey/AppSecret).
- **WeCom:** a smart bot with long connection (Bot ID + Secret).
- **Telegram:** a bot token from @BotFather.
- **Self-hosting:** a Docker host or Kubernetes cluster, a TLS cert or reverse proxy, a public URL for inbound webhooks (or a tunnel), and optional SMTP for invitations.
- **Not needed:** PostgreSQL, unless/until a Postgres storage backend is added (sqlite first).

## 7. Phase 1 deliverables in this commit

- `packages/team/team-contracts`: real contracts (types, zod schemas, protocol, events, Context keys, Service Definitions) plus unit tests.
- `packages/team/team-*`: 22 owner-annotated **stub** packages (no-op plugins). They are registered in the root tsconfig and lockfile now, so workstreams don't conflict on root config.
- `packages/bundle/team-app`: per-workstream patch files (empty layers). `packages/bundle/team-daemon-app` (`@deepseek-ai/dsh-team-daemon-app`): stub.
- Profiles `team` and `team-daemon` in `PROFILE_TEMPLATES`.
- README attribution note.

## 8. Build status (Phase 1)

- **Node:** the box default Node v20.19.2 cannot run the repo's pinned pnpm 11.28.5 (`ERR_UNKNOWN_BUILTIN_MODULE: node:sqlite`). The repo requires Node `^22.19 || >=24`. We installed Node v22.20.0 at `/workspace/.tools/node-v22.20.0-linux-x64` and prefix `PATH` with its `bin`. No other fixes were needed.
- **Upstream baseline** (`master` @ `d743267388`): `pnpm install` OK (about 1 min); `pnpm run build` OK (exit 0, 7m51s; native addon, host tsc + tsdown, desktop bundle, client tsc + tsdown, web Vite). Only deprecation warnings. Log: `/workspace/dsh-build-baseline.log`.
- **This branch** (contracts + stubs + bundles + profiles): see the commit message for the result of the rebuild. Contract unit tests: `pnpm exec vitest run packages/team/team-contracts` (6 passing).
- **Not run in Phase 1:** repo hygiene/doc gates (`pnpm run hygiene`, `doc-sync`, `verify-translation-pairing`, catalog generators). New packages don't yet carry `README.zh.md`/`README.i18n.yaml`/locale metadata, and the README fork notice changes the i18n hash. The integrator will bring these gates green before any upstreaming. Workstreams should keep `tsc -b`, `vitest`, and `pnpm run build` green.

## 9. Integration status

The six workstream branches were merged into `multica-alignment` and the contracts moved to v2. See `CONTRACT-REQUESTS.md` ("Integrator resolution") and `CONTRACTS-CHANGELOG.md`.

## 10. Executor prompts

Hand one paragraph to each parallel executor verbatim.

**WS-A (Identity, workspaces, Access, work graph).** Work only on the box in `/workspace/dsh-multica` (git branch `multica-alignment`; commit locally; never push or open PRs). First run `export PATH=/workspace/.tools/node-v22.20.0-linux-x64/bin:$PATH`. Read `docs/multica-alignment/PLAN.md` (section 5, WS-A), `packages/AGENTS.md`, and `packages/team/team-contracts/src/{workspace,board,mention,services,events,api}.ts`.

You exclusively own `packages/team/team-auth`, `packages/team/team-board`, and `packages/bundle/team-app/patches/ws-a.patch.yml`. Edit nothing else, except adding deps to your own package.json files and re-running `pnpm install`. Contract changes go to your section of `docs/multica-alignment/CONTRACT-REQUESTS.md`.

Implement as Cordis Services:
- `TeamAuthService`, `TeamWorkspaceService`, and `TeamAccessPolicy` (ctx keys `teamAuth`, `teamWorkspaces`, `teamAccess`).
- `TeamBoardService` (`teamBoard`), on `@deepseek-ai/dsh-storage-domain` with the sqlite backend.

Scope:
- Users, sessions, PATs, daemon tokens, and ≤24h run tokens; auth routes under `/api/team/auth`.
- Workspaces with slug, issue prefix, and context; memberships, invitations, and the owner/admin/member rules.
- Agent Access (admins never bypass it).
- Issues with per-workspace numbering, statuses and categories, priority, assignee, labels, custom properties, sub-issues, and board positions with CAS updates.
- Projects and resources; comments with threads, `/note`, and `parseMentions`; activity; subscriptions; and the member-only inbox.
- Emit `team/*` events only after writes complete, and mount your plugins in `ws-a.patch.yml`.

Acceptance:
- Unit tests for the role/Access matrix, concurrent issue numbering, CAS conflicts, mention parsing, and inbox subscribe/merge/auto-archive.
- A Loader REAL-composition test that boots base + your rows with sqlite and shows data persisting across restart.
- An HMR disposal test.
- `pnpm exec tsc -b packages/team/team-auth packages/team/team-board`, `pnpm exec vitest run packages/team/team-auth packages/team/team-board`, and `pnpm run build` all pass.

**WS-B (Agents, squads, skills, run queue, dispatch, chat).** Work only on the box in `/workspace/dsh-multica` (branch `multica-alignment`; local commits only; no push or PR). Run `export PATH=/workspace/.tools/node-v22.20.0-linux-x64/bin:$PATH`. Read `docs/multica-alignment/PLAN.md` (WS-B), `packages/AGENTS.md`, and `packages/team/team-contracts/src/{agents,runs,runtime,channels,services,events,mention}.ts`.

You exclusively own `packages/team/team-agents`, `packages/team/team-runs`, `packages/team/team-dispatch`, and `packages/bundle/team-app/patches/ws-b.patch.yml`. Contract changes go to `docs/multica-alignment/CONTRACT-REQUESTS.md`.

Implement:
- `TeamAgentDirectory` (`teamAgents`): agents with archive-cancels-runs, squads, and the skill store with `.skill`/zip/URL import and refresh.
- `TeamRunQueue` (`teamRuns`): a durable storage-domain queue enforcing `RUN_TRANSITIONS`; atomic `claim` with per-agent and per-runtime concurrency; dedup and coalescing of one queued run per agent+issue; auto-retry for `AUTO_RETRYABLE_REASONS` up to `maxAttempts`; queued-expiry; cancel, retry, and steer. A failed run moves the issue `in_progress→todo` when nothing else is active.
- `TeamDispatcher` + `TeamChatService` (`teamDispatch`, `teamChat`):
  - Triggers: assignment (not backlog), agent/squad @mention, reply routing, and `@all`/`/note` suppression.
  - Squad leader runs with a system-managed protocol, a roster rendered with `renderMention`, and the squad instructions, plus the leader re-trigger table and self-loop guard.
  - `previewCommentTriggers`, and `buildAssignment` (workspace context + project + issue + comments + skills + workdir hint + run token from `ctx.teamAuth`).
  - `writeBack`: comment, `in_review`/`in_progress` status, chat message, autopilot run.
  - Private chat sessions with a `/clear` boundary.

Consume board/auth/access only via `ctx.*`, using in-memory fakes in tests. Mount rows in `ws-b.patch.yml`.

Acceptance:
- Table-driven transition, claim-concurrency, dedup, and retry tests.
- The squad scenario test (assign→leader only; leader @member→member run; member update without mention→leader re-run; leader self-comment→no run).
- Chat→run and `/clear` prompt tests.
- A Loader composition test.
- `tsc -b`, `vitest` for your packages, and `pnpm run build` pass.

**WS-C (Runtimes, daemon, execution backends).** Work only on the box in `/workspace/dsh-multica` (branch `multica-alignment`; local commits; never push or PR). Run `export PATH=/workspace/.tools/node-v22.20.0-linux-x64/bin:$PATH`. Read `docs/multica-alignment/PLAN.md` (WS-C), `packages/AGENTS.md`, `packages/team/team-contracts/src/{runtime,runs,agents,services}.ts`, and the READMEs of `packages/subagent/*`, `packages/experimental/webhook` (Session-creation pattern), and `packages/sandbox`.

You exclusively own `packages/team/team-runtime`, `packages/team/team-daemon`, `packages/team/team-backend-dsh`, `packages/team/team-backend-cli`, `packages/bundle/team-daemon-app` (its `cordis.patch.yml`), and `packages/bundle/team-app/patches/ws-c.patch.yml`. Contract changes go to `CONTRACT-REQUESTS.md`.

Implement:
- **Host side:** `TeamRuntimeRegistry` (`teamRuntimes`).
  - Gateway at `/api/team/daemon/ws` plus HTTP fallback, speaking the contract `DaemonRequest`/`DaemonNotification` with daemon-token auth via `ctx.teamAuth`.
  - Runtime records (machine × backend × workspace), heartbeats and online/unstable/offline status per `RUNTIME_TIMING`, the `runs.available` push, cancel/steer forwarding, and private/public visibility.
- **Daemon side:** `TeamBackendRegistry` (`teamBackends`) in the `team-daemon` profile, plus an *embedded* mode mounted in the `team` profile so one process closes the loop.
  - CLI detection; per-run workdirs with directory locks (`waiting_local_directory`); git checkout of project resources.
  - Skill materialization into each backend's skill dir; `RUN_ENV` injection; concurrency slots; reclaim after restart.
- **`team-backend-dsh`:** creates a normal dsh Agent Session (sandbox on), maps events→`RunEvent`, and supports steering.
- **`team-backend-cli`:** Claude Code and Codex via the existing subagent drivers; generic ACP (gemini/kimi/qwen/opencode); stream-json adapters for cursor-agent/copilot; `agent_error.*` classification.

Acceptance:
- Protocol round-trip tests and fake-clock heartbeat/offline tests.
- Two daemons never double-claim.
- Cancel kills the process.
- Fake-executable tests per CLI backend.
- An e2e with `packages/test-support/llm-mock-server` where `dsh --profile team` with the embedded daemon runs a dsh-provider agent to `completed`, with streamed events.
- `tsc -b`, `vitest`, and `pnpm run build` pass.

**WS-D (Autopilots and Git hosts).** Work only on the box in `/workspace/dsh-multica` (branch `multica-alignment`; local commits; no push or PR). Run `export PATH=/workspace/.tools/node-v22.20.0-linux-x64/bin:$PATH`. Read `docs/multica-alignment/PLAN.md` (WS-D), `packages/AGENTS.md`, `packages/team/team-contracts/src/{automation,vcs,services,api}.ts`, `packages/schedule/schedule` (reuse its cron helpers), and `packages/experimental/webhook-github` (HMAC ingress pattern).

You exclusively own `packages/team/team-autopilot`, `packages/team/team-vcs`, `packages/team/team-vcs-github`, `packages/team/team-vcs-gitlab`, `packages/team/team-vcs-gitea` (Gitea + Forgejo), and `packages/bundle/team-app/patches/ws-d.patch.yml`. Contract changes go to `CONTRACT-REQUESTS.md`.

Implement `TeamAutopilotService` (`teamAutopilots`):
- CRUD and collaborators; cron + IANA time zone with next-run preview.
- Webhook ingress at `/api/team/hooks/autopilot/<token>`: 256 KiB cap, hashed and rotatable token, optional HMAC, `Idempotency-Key`/`X-GitHub-Delivery` dedup, event/action inference and filters, the 200 accepted/skipped/ignored/duplicate contract, delivery records, and replay.
- Modes `create_issue` (via `ctx.teamBoard`) and `run_only` (via `ctx.teamRuns`; skipped when offline); auto-pause at ≥50 runs and ≥90% failures over 7 days; Run now.

Implement `TeamVcsService` (`teamVcs`) and three `TeamVcsProvider`s:
- Connect: verify the token, generate the webhook secret, store secrets via `ctx.credentials`.
- Webhooks at `/api/team/hooks/vcs/<connectionId>` with per-provider signature verification.
- PR upsert; auto-link via `extractLinkedIssueKeys` honoring exclusions; manual link/unlink.
- CI + mergeability refresh, all-merged→status, and activity entries.

Acceptance:
- Cron DST tests (`Asia/Shanghai`, `America/New_York`).
- Webhook response-matrix and idempotency tests.
- Per-provider signature tests with recorded fixtures and no network.
- Linking-rule and merge→status tests.
- A Loader composition test.
- `tsc -b`, `vitest`, and `pnpm run build` pass.

**WS-E (IM channels).** Work only on the box in `/workspace/dsh-multica` (branch `multica-alignment`; local commits; never push or PR). Run `export PATH=/workspace/.tools/node-v22.20.0-linux-x64/bin:$PATH`. Read `docs/multica-alignment/PLAN.md` (WS-E), `packages/AGENTS.md`, and `packages/team/team-contracts/src/{channels,services,api}.ts`.

You exclusively own `packages/team/team-channels`, `packages/team/team-channel-slack`, `packages/team/team-channel-lark`, `packages/team/team-channel-dingtalk`, `packages/team/team-channel-wecom`, `packages/team/team-channel-telegram`, and `packages/bundle/team-app/patches/ws-e.patch.yml`. Contract changes go to `CONTRACT-REQUESTS.md`.

Implement `TeamChannelService` (`teamChannels`):
- Installations with one bot ↔ one agent and secrets in `ctx.credentials`; an external-user↔workspace-user binding via a one-time code.
- Inbound pipeline: verify → DM or bot-mention only → membership check → `parseChannelCommand`:
  - `/issue` creates an issue via `ctx.teamBoard`.
  - `/new` creates a new chat and rebinds.
  - `/clear` calls `ctx.teamChat.clearContext`.
  - Anything else goes to `ctx.teamChat.send`.
- Outbound replies on `team/chat-message`/`team/run-changed` to the same DM or thread, with per-chat/thread/topic isolation.

Implement five `TeamChannelProvider`s, each owning its transport: Slack Socket Mode, Feishu/Lark long connection, DingTalk Stream, WeCom smart-bot long connection, and Telegram `getUpdates` long polling (optional webhook mode at `/api/team/hooks/channel/<id>`). Handle text first.

Acceptance:
- Adapter tests against recorded payload fixtures and fake socket/HTTP servers (no real tokens).
- Command, mention-filter, and thread-isolation tests.
- An e2e with fake chat/board where a DM→run→reply lands in the same conversation.
- Env-gated live smoke scripts, documented per provider.
- `tsc -b`, `vitest`, and `pnpm run build` pass.

**WS-F (Surfaces: API, CLI, Web UI, Desktop, self-hosting).** Work only on the box in `/workspace/dsh-multica` (branch `multica-alignment`; local commits; never push or PR). Run `export PATH=/workspace/.tools/node-v22.20.0-linux-x64/bin:$PATH`. Read `docs/multica-alignment/PLAN.md` (WS-F), `packages/AGENTS.md`, `packages/client/AGENTS.md`, `packages/client/README.md`, and all of `packages/team/team-contracts/src`.

You exclusively own:
- `packages/team/team-api` and `packages/team/team-cli`.
- New client packages `packages/client/ui-team-*`, plus their entries in `tsconfig.client.json` (only you touch that file for team work).
- `deploy/team/**`, `docs/user/guide/team-*.md`, and `packages/bundle/team-app/patches/ws-f.patch.yml`.

Contract changes go to `CONTRACT-REQUESTS.md`.

Implement:
- **REST** under `/api/team/v1` over the `ctx.team*` interfaces only (map `TeamError` codes to HTTP; cursor pagination), plus **SSE** `/api/team/v1/events` filtered by membership. Develop against in-memory fakes in `team-api/tests/fakes`.
- **The `dsh-team` CLI:** login, workspace, issue (create/list/view/comment/assign/status/rerun), agent, squad, skill import, runtime, run (logs/cancel/retry), autopilot, and `daemon start` delegating to `dsh --profile team-daemon`. Support `--output json` and the `DSH_TEAM_TOKEN`/`DSH_TEAM_SERVER_URL` env vars.
- **Web UI client plugins:**
  - Workspace switcher and kanban/list board.
  - Issue detail with the mention composer and trigger preview, activity, execution log with live transcript, and PR cards.
  - Projects, Agents (Access, model picker), Squads, Skills, Runtimes, Autopilots (schedule editor, webhook reveal/rotate, history), Inbox, Chat (reuse ui-chat/ui-conversation), and Settings (members/roles, code integrations, channels).
- **Self-hosting:** a Dockerfile, docker-compose, and a Helm chart running `dsh --profile team` with persistent storage behind TLS.

Acceptance:
- Route contract tests (auth required, 403 on Access).
- SSE filtering tests.
- CLI help/JSON snapshot tests.
- A web e2e: create issue → assign agent → run appears.
- A documented `docker compose up` smoke serving `/api/team/v1/health`.
- `tsc -b` for host and client, and `pnpm run build`, pass.
