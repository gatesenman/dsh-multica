# @deepseek-ai/dsh-team-autopilot

Autopilots for the dsh team plane, registered as `ctx.teamAutopilots`: recurring work (cron + IANA time zone) or event-driven work (a signed, idempotent webhook). Each fire either files an issue for an agent or squad (`create_issue`, through `ctx.teamBoard`) or enqueues a run directly (`run_only`, through `ctx.teamRuns`). Owner: workstream **WS-D**; see [PLAN](../../../docs/multica-alignment/PLAN.md).

## Use this package

Mount the default export (`TeamAutopilotServiceImpl`) on a Host that provides `storageDomain`, `webServer`, and `credentials`. The `team` profile mounts it from `packages/bundle/team-app/patches/ws-d.patch.yml`. The service reads the other team services through `ctx.get` when it needs them: `teamWorkspaces`, `teamAccess`, `teamAgents`, `teamBoard`, `teamRuns`, and `teamRuntimes`. It can therefore mount before they exist. An operation that needs a missing service fails with `TeamError('unavailable')`.

| Config | Default | Meaning |
|---|---|---|
| `scheduler` | `true` | Fire schedule triggers from an in-process timer. |

### Operations

- **CRUD.** `create`, `update`, `archive`, `list`, and `get`. Only workspace members create autopilots. The creator, the collaborators, and workspace owners/admins edit them. Only the creator and owners/admins change `collaboratorIds`. The acting member must pass `teamAccess.canRunAgent` for the assigned agent (for a squad, its leader). The owner's role does not bypass this. Access is checked again at every fire, with the creator as the principal.
- **Schedules.** Five-field cron plus an IANA zone, canonicalized by the `@deepseek-ai/dsh-schedule` cron engine. `previewNextRuns(cron, zone, count)` returns the next instants. A wall-clock time removed by a DST gap is skipped, and a repeated fall-back hour fires once. Each trigger's next instant is a durable cursor. After downtime, the missed occurrences coalesce into one fire.
- **Webhook ingress** at `POST /api/team/hooks/autopilot/<token>`:
  - The token is 256 random bits. Only its SHA-256 and a four-character hint are stored. The clear token is returned once, by `create` or `rotateWebhookToken`.
  - The body cap is 256 KiB. A larger body gets `413`.
  - The HMAC is optional. Set it with `setSigningSecret`. The secret is stored through `ctx.credentials`, and requests must carry `X-Hub-Signature-256: sha256=<hex>`.
  - Dedup is per trigger, keyed by `Idempotency-Key`, then `X-GitHub-Delivery`.
  - Event inference order: `X-GitHub-Event` → `X-Gitlab-Event` → `X-Gitea-Event` → `X-Event-Type` → payload `event` → payload `type` → `webhook`.
  - Action inference order: payload `action` → payload `object_attributes.action`.
  - A filter row matches when its event equals the inferred event and its actions are empty or include the inferred action.
- **Response contract.** Every authenticated request answers HTTP 200 with `{ status, deliveryId, autopilotRunId, reason, event, action }`. The status values are:
  - `accepted`: fired.
  - `skipped`: the autopilot is paused, the trigger is disabled, the `run_only` runtime is offline, or the fire failed.
  - `ignored`: no filter matched.
  - `duplicate`: the key was already seen. The response carries the first delivery's id.

  Errors return `{ error: { code, message } }`: `404` unknown token, `401` bad signature, `400` non-JSON body, `413` too large, `405` not POST, and `503` signing secret unavailable.
- **Delivery records.** Every delivery is recorded, including rejected ones; the newest 500 per autopilot are kept. `replay(principal, deliveryId)` fires a stored payload again with `source: 'replay'`. A replay skips dedup and filters.
- **Runs.** `runNow` fires with `source: 'manual'`. `runs(autopilotId)` lists newest first. Outcomes follow `team/run-changed`. A `run_only` run is matched by its `autopilot` trigger. A `create_issue` run is matched by the issue it works on.
- **Auto-pause.** When the last 7 days hold at least 50 finished runs and at least 90% of them failed, the autopilot is paused, with a reason.
- `triggerContext(autopilotRunId)` returns the autopilot, its run, and the causing delivery, for the dispatcher's prompt rendering.

Events: `team/autopilot-run`, emitted after each run record commits.

## Model Experience

### Autopilot runs

#### What the model sees

Nothing directly. The package registers no tools or prompts. A `create_issue` fire writes the runbook, plus a fenced and truncated (16 KiB) copy of the webhook payload, into the created issue's description. The dispatcher renders that description into the agent's prompt like any other issue.

#### Token effect

The issue description adds the runbook plus at most 16 KiB of payload JSON to the prompt of the run that works on that issue.

#### KV Cache effect

Independent: the package never edits an existing prompt prefix.

## Known Limitations and Deferred Work

- Integrations act as a member: board writes use the autopilot creator as principal, because the contracts have no system principal (see CONTRACT-REQUESTS.md, WS-D).
- Every create/update/archive/auto-pause emits `team/autopilot-changed` (contracts v2); team-board turns an auto-pause into an `autopilot_paused` inbox item for the creator and collaborators. Run outcomes are derived from `team/run-changed` here, not reported by the dispatcher.
- A `run_only` fire treats a missing `ctx.teamRuntimes` as "runtime offline" and skips the fire.
- New webhook triggers added through `update` get a token that nobody holds. Call `rotateWebhookToken` to obtain one.
