/**
 * TeamAutopilotService (ctx.teamAutopilots): autopilot CRUD and collaborators,
 * cron schedules in IANA zones, the signed/idempotent webhook ingress, the
 * `create_issue` / `run_only` modes, run history, and auto-pause.
 */
import { createHash, randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Context, Service } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import z from '@deepseek-ai/schemastery'
import {
  AUTOPILOT_WEBHOOK_MAX_BYTES, Autopilot, TEAM_API_ROUTES, TERMINAL_RUN_STATUSES, TeamError,
} from '@deepseek-ai/dsh-team-contracts'
import type {
  AgentDefinition, AutopilotCreateInput, AutopilotId, AutopilotPatch, AutopilotRun, AutopilotRunId, AutopilotTrigger,
  AutopilotTriggerDraft, AutopilotTriggerId, AutopilotWebhookAnswer, AutopilotWebhookResult, Principal, Run, TeamAutopilotService,
  UserId, WebhookDelivery, WebhookDeliveryId, WebhookHeaders, WorkspaceId,
} from '@deepseek-ai/dsh-team-contracts'
import { MAX_PREVIEW_RUNS, nextCronRun, normalizeCron, previewCronRuns } from './cron.ts'
import { BodyTooLargeError, flattenHeaders, readBoundedBody, respondJson } from './http.ts'
import { autopilotDomain, type ScheduleCursor } from './storage.ts'
import {
  filtersMatch, generateWebhookToken, hashWebhookToken, header, idempotencyKey, inferEvent, verifyHmacSha256,
  webhookTokenHint,
} from './webhook.ts'

/** Auto-pause: at least this many finished runs in the window… */
export const AUTO_PAUSE_MIN_RUNS = 50
/** …of which at least this fraction failed. */
export const AUTO_PAUSE_FAILURE_RATIO = 0.9
/** Auto-pause look-back window. */
export const AUTO_PAUSE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000
/** Retained delivery records per autopilot (oldest pruned first). */
export const MAX_DELIVERIES_PER_AUTOPILOT = 500
/** Retained run records per autopilot (oldest pruned first). */
export const MAX_RUNS_PER_AUTOPILOT = 1000
/** Longest setTimeout delay Node accepts. */
const MAX_TIMER_DELAY_MS = 2_147_483_647
/** Bytes of webhook payload quoted into a created issue's description. */
const ISSUE_PAYLOAD_QUOTE_BYTES = 16 * 1024

type WebhookTrigger = Extract<AutopilotTrigger, { kind: 'webhook' }>
type ScheduleTrigger = Extract<AutopilotTrigger, { kind: 'schedule' }>
type CreateInput = AutopilotCreateInput

/** Plugin configuration. */
export interface Config {
  /** Fire schedule triggers from an in-process timer (disable for tests or a passive replica). */
  scheduler?: boolean
}

let sequence = 0

function errorReason(error: unknown): string {
  if (error instanceof TeamError) return `${error.code}: ${error.message}`.slice(0, 500)
  return `error: ${error instanceof Error ? error.message : String(error)}`.slice(0, 500)
}

function cursorKey(autopilotId: string, triggerId: string): string {
  return `${autopilotId}/${triggerId}`
}

/** Service implementation registered as `ctx.teamAutopilots`. */
export class TeamAutopilotServiceImpl extends Service implements TeamAutopilotService {
  static inject = ['storageDomain', 'webServer', 'credentials']

  static Config: z<Config> = z.object({
    scheduler: z.boolean().default(true),
  })

  /** Wall clock in epoch ms; tests replace it to drive schedules and windows deterministically. */
  now(): number {
    return Date.now()
  }

  private domain!: Domain<typeof autopilotDomain>
  private chain: Promise<unknown> = Promise.resolve()
  private timer: ReturnType<typeof setTimeout> | undefined
  private stopping = false
  private readonly schedulerEnabled: boolean

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'teamAutopilots')
    this.schedulerEnabled = config.scheduler ?? true
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(autopilotDomain)
    this.domain = domain
    this.ctx.effect(() => async () => {
      this.stopping = true
      if (this.timer !== undefined) clearTimeout(this.timer)
      this.timer = undefined
      await this.chain
      await domain.close()
    }, 'team-autopilot: domain')
    this.ctx.effect(() => this.ctx.webServer.register({
      kind: 'prefix',
      path: TEAM_API_ROUTES.autopilotWebhook,
      handler: (request, response) => this.handleHttp(request, response),
    }), `team-autopilot: ${TEAM_API_ROUTES.autopilotWebhook}`)
    this.ctx.on('team/run-changed', (run: Run) => {
      if (!TERMINAL_RUN_STATUSES.has(run.status)) return
      void this.serialize(() => this.applyRunOutcome(run)).catch((error: unknown) => {
        this.ctx.logger.warn(`team-autopilot: recording a run outcome failed: ${String(error)}`)
      })
    })
    // Catch up schedules missed while stopped (coalesced to one fire per trigger), then arm.
    await this.serialize(async () => {
      for (const autopilot of this.domain.table('autopilots').entries()) await this.syncCursors(autopilot[1])
      await this.runDue(this.now())
    })
  }

  // ── reads ────────────────────────────────────────────────────────────────

  list(workspaceId: WorkspaceId): readonly Autopilot[] {
    return [...this.domain.table('autopilots').entries()]
      .map(([, autopilot]) => autopilot)
      .filter(autopilot => autopilot.workspaceId === workspaceId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  }

  get(autopilotId: AutopilotId): Autopilot | undefined {
    return this.domain.table('autopilots').get(autopilotId)
  }

  runs(autopilotId: AutopilotId): readonly AutopilotRun[] {
    return [...this.domain.table('runs').entries()]
      .map(([, run]) => run)
      .filter(run => run.autopilotId === autopilotId)
      .sort((a, b) => b.id.localeCompare(a.id))
  }

  deliveries(autopilotId: AutopilotId): readonly WebhookDelivery[] {
    return [...this.domain.table('deliveries').entries()]
      .map(([, delivery]) => delivery)
      .filter(delivery => delivery.autopilotId === autopilotId)
      .sort((a, b) => b.id.localeCompare(a.id))
  }

  /**
   * Context a dispatcher needs to render an autopilot-triggered run: the
   * autopilot, its run record, and the webhook delivery that caused it (if any).
   */
  triggerContext(autopilotRunId: AutopilotRunId): {
    readonly autopilot: Autopilot
    readonly run: AutopilotRun
    readonly delivery: WebhookDelivery | null
  } | undefined {
    const run = this.domain.table('runs').get(autopilotRunId)
    const autopilot = run === undefined ? undefined : this.get(run.autopilotId)
    if (run === undefined || autopilot === undefined) return undefined
    const delivery = [...this.domain.table('deliveries').entries()]
      .map(([, d]) => d).find(d => d.autopilotRunId === autopilotRunId) ?? null
    return { autopilot, run, delivery }
  }

  previewSchedule(cron: string, timeZone: string, count = 5, from: number = this.now()): readonly string[] {
    return previewCronRuns(cron, timeZone, Math.min(count, MAX_PREVIEW_RUNS), from)
  }

  // ── writes ───────────────────────────────────────────────────────────────

  create(principal: Principal, workspaceId: WorkspaceId, input: CreateInput): Promise<{
    autopilot: Autopilot
    webhookTokens: Readonly<Record<string, string>>
  }> {
    return this.serialize(async () => {
      const userId = this.requireMember(principal, workspaceId)
      const webhookTokens: Record<string, string> = {}
      const triggers = this.normalizeTriggers(input.triggers, [], webhookTokens)
      const autopilot = this.validate({
        ...input,
        id: this.newId('ap') as AutopilotId,
        workspaceId,
        triggers,
        status: 'active',
        pausedReason: null,
        createdBy: userId,
        createdAt: this.iso(),
      })
      this.checkAssignee(principal, autopilot)
      await this.domain.table('autopilots').put(autopilot.id, autopilot)
      await this.syncCursors(autopilot)
      this.armTimer()
      this.ctx.emit('team/autopilot-changed', autopilot)
      return { autopilot, webhookTokens }
    })
  }

  update(principal: Principal, autopilotId: AutopilotId, patch: AutopilotPatch): Promise<Autopilot> {
    return this.serialize(async () => {
      const current = this.requireAutopilot(autopilotId)
      this.requireEditor(principal, current)
      const collaboratorsChanged = patch.collaboratorIds !== undefined
        && JSON.stringify(patch.collaboratorIds) !== JSON.stringify(current.collaboratorIds)
      if (collaboratorsChanged) this.requireOwnerOrManager(principal, current)
      const { id: _id, workspaceId: _ws, createdBy: _by, createdAt: _at, triggers, ...rest } = patch
      let nextTriggers = current.triggers
      if (triggers !== undefined) nextTriggers = this.normalizeTriggers(triggers, current.triggers, {})
      const next = this.validate({ ...current, ...rest, triggers: nextTriggers })
      if (patch.status !== undefined && patch.status !== current.status) {
        next.pausedReason = patch.status === 'paused' ? (patch.pausedReason ?? 'paused manually') : null
      }
      if (patch.assignee !== undefined) this.checkAssignee(principal, next)
      await this.domain.table('autopilots').put(next.id, next)
      for (const old of current.triggers) {
        const kept = next.triggers.find(t => t.id === old.id && t.kind === 'webhook')
        if (old.kind === 'webhook' && old.signingSecretRef !== null && kept === undefined) {
          await this.ctx.credentials.unset(credentialRef(old.signingSecretRef))
        }
      }
      await this.syncCursors(next)
      this.armTimer()
      this.ctx.emit('team/autopilot-changed', next)
      return next
    })
  }

  archive(principal: Principal, autopilotId: AutopilotId): Promise<Autopilot> {
    return this.update(principal, autopilotId, { status: 'archived' })
  }

  rotateWebhookToken(principal: Principal, autopilotId: AutopilotId, triggerId: string): Promise<{ token: string }> {
    return this.serialize(async () => {
      const current = this.requireAutopilot(autopilotId)
      this.requireEditor(principal, current)
      const token = generateWebhookToken()
      const next = this.replaceWebhookTrigger(current, triggerId, trigger => ({
        ...trigger, tokenHash: hashWebhookToken(token), tokenHint: webhookTokenHint(token),
      }))
      await this.domain.table('autopilots').put(next.id, next)
      return { token }
    })
  }

  setSigningSecret(principal: Principal, autopilotId: AutopilotId, triggerId: string, secret: string | null): Promise<Autopilot> {
    return this.serialize(async () => {
      const current = this.requireAutopilot(autopilotId)
      this.requireEditor(principal, current)
      if (secret !== null && secret.length < 8) throw new TeamError('invalid', 'signing secret must be at least 8 characters')
      const ref = `TEAM_AUTOPILOT_HMAC_${createHash('sha256').update(`${autopilotId}\0${triggerId}`).digest('hex').slice(0, 24).toUpperCase()}`
      const signingSecretRef = secret === null ? null : ref
      const next = this.replaceWebhookTrigger(current, triggerId, trigger => ({ ...trigger, signingSecretRef }))
      if (secret === null) await this.ctx.credentials.unset(credentialRef(ref))
      else await this.ctx.credentials.set(credentialRef(ref), secret)
      await this.domain.table('autopilots').put(next.id, next)
      this.ctx.emit('team/autopilot-changed', next)
      return next
    })
  }

  runNow(principal: Principal, autopilotId: AutopilotId): Promise<AutopilotRun> {
    return this.serialize(async () => {
      const autopilot = this.requireAutopilot(autopilotId)
      this.requireEditor(principal, autopilot)
      if (autopilot.status === 'archived') throw new TeamError('conflict', 'autopilot is archived')
      return this.fire(autopilot, null, 'manual', null)
    })
  }

  replay(principal: Principal, deliveryId: WebhookDeliveryId): Promise<AutopilotRun> {
    return this.serialize(async () => {
      const delivery = this.domain.table('deliveries').get(deliveryId)
      if (delivery === undefined) throw new TeamError('not_found', 'delivery not found')
      const autopilot = this.requireAutopilot(delivery.autopilotId)
      this.requireEditor(principal, autopilot)
      if (delivery.response === 'rejected') throw new TeamError('conflict', 'a rejected delivery cannot be replayed')
      if (autopilot.status === 'archived') throw new TeamError('conflict', 'autopilot is archived')
      const run = await this.fire(autopilot, delivery.triggerId, 'replay', { event: delivery.event, action: null, payload: delivery.payload })
      await this.recordDelivery({
        ...delivery,
        id: this.newId('dl') as WebhookDeliveryId,
        idempotencyKey: null,
        response: run.status === 'accepted' ? 'accepted' : 'skipped',
        autopilotRunId: run.id,
        receivedAt: this.iso(),
      })
      return run
    })
  }

  // ── webhook ingress ──────────────────────────────────────────────────────

  receiveWebhook(token: string, headers: WebhookHeaders, rawBody: Uint8Array): Promise<AutopilotWebhookResult> {
    if (rawBody.byteLength > AUTOPILOT_WEBHOOK_MAX_BYTES) return Promise.resolve(failure(413, 'too_large', 'request body is too large'))
    return this.serialize(async () => {
      const found = this.findByToken(token)
      if (found === undefined) return failure(404, 'not_found', 'unknown webhook')
      const { autopilot, trigger } = found
      const key = idempotencyKey(headers)
      if (trigger.signingSecretRef !== null) {
        const secret = await this.ctx.credentials.resolve(credentialRef(trigger.signingSecretRef))
        if (secret === undefined || secret.value === '') return failure(503, 'unavailable', 'webhook signing secret is unavailable')
        if (!verifyHmacSha256(secret.value, rawBody, header(headers, 'x-hub-signature-256'))) {
          await this.recordDelivery(this.delivery(autopilot, trigger, key, inferEvent(headers, undefined).event, null, 'rejected', null))
          return failure(401, 'unauthenticated', 'invalid webhook signature')
        }
      }
      let payload: unknown = {}
      if (rawBody.byteLength > 0) {
        try {
          payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBody))
        } catch {
          await this.recordDelivery(this.delivery(autopilot, trigger, key, inferEvent(headers, undefined).event, null, 'rejected', null))
          return failure(400, 'invalid', 'request body is not valid UTF-8 JSON')
        }
      }
      const { event, action } = inferEvent(headers, payload)
      const answer = (status: AutopilotWebhookAnswer['status'], deliveryId: WebhookDeliveryId, runId: string | null, reason: string | null): AutopilotWebhookResult => ({
        httpStatus: 200, body: { status, deliveryId, autopilotRunId: runId, reason, event, action },
      })
      if (key !== null) {
        const prior = [...this.domain.table('deliveries').entries()].map(([, d]) => d).find(d => d.triggerId === trigger.id
          && d.idempotencyKey === key && d.response !== 'rejected' && d.response !== 'duplicate')
        if (prior !== undefined) {
          await this.recordDelivery(this.delivery(autopilot, trigger, key, event, payload, 'duplicate', prior.autopilotRunId))
          return answer('duplicate', prior.id, prior.autopilotRunId, 'duplicate')
        }
      }
      let status: 'accepted' | 'skipped' | 'ignored'
      let reason: string | null = null
      let run: AutopilotRun | null = null
      if (autopilot.status !== 'active') {
        status = 'skipped'
        reason = autopilot.status
      } else if (!trigger.enabled) {
        status = 'skipped'
        reason = 'trigger_disabled'
      } else if (!filtersMatch(trigger.filters, event, action)) {
        status = 'ignored'
        reason = 'filtered'
      } else {
        run = await this.fire(autopilot, trigger.id, 'webhook', { event, action, payload })
        status = run.status === 'accepted' ? 'accepted' : 'skipped'
        reason = run.reason
      }
      const delivery = this.delivery(autopilot, trigger, key, event, payload, status, run?.id ?? null)
      await this.recordDelivery(delivery)
      return answer(status, delivery.id, run?.id ?? null, reason)
    })
  }

  private async handleHttp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      const pathname = new URL(request.url ?? '/', 'http://localhost').pathname
      const rest = pathname.slice(TEAM_API_ROUTES.autopilotWebhook.length)
      const token = rest.startsWith('/') ? rest.slice(1) : ''
      if (token === '' || token.includes('/')) {
        respondJson(response, 404, { error: { code: 'not_found', message: 'unknown webhook' } })
        return
      }
      if (request.method !== 'POST') {
        response.setHeader('allow', 'POST')
        respondJson(response, 405, { error: { code: 'method_not_allowed', message: 'use POST' } })
        return
      }
      let body: Uint8Array
      try {
        body = await readBoundedBody(request, AUTOPILOT_WEBHOOK_MAX_BYTES)
      } catch (error: unknown) {
        if (error instanceof BodyTooLargeError) respondJson(response, 413, { error: { code: 'too_large', message: error.message } })
        else respondJson(response, 400, { error: { code: 'invalid', message: 'request body was aborted' } })
        return
      }
      const result = await this.receiveWebhook(decodeURIComponent(token), flattenHeaders(request), body)
      respondJson(response, result.httpStatus, result.body)
    } catch (error: unknown) {
      this.ctx.logger.warn(`team-autopilot: webhook failed: ${String(error)}`)
      if (!response.headersSent) respondJson(response, 503, { error: { code: 'unavailable', message: 'webhook ingress is unavailable' } })
    }
  }

  // ── firing ───────────────────────────────────────────────────────────────

  private async fire(
    autopilot: Autopilot, triggerId: AutopilotTriggerId | null, source: AutopilotRun['source'],
    context: { readonly event: string; readonly action: string | null; readonly payload: unknown } | null,
  ): Promise<AutopilotRun> {
    const run: AutopilotRun = {
      id: this.newId('apr') as AutopilotRunId,
      autopilotId: autopilot.id,
      triggerId,
      source,
      status: 'accepted',
      reason: null,
      issueId: null,
      runId: null,
      at: this.iso(),
    }
    try {
      const principal: Principal = { kind: 'user', userId: autopilot.createdBy }
      const agent = this.resolveAgent(autopilot)
      const access = this.need('teamAccess')
      if (!access.canRunAgent(principal, agent)) throw new TeamError('forbidden', 'the autopilot owner may not run this agent')
      if (autopilot.mode === 'create_issue') {
        const issue = await this.need('teamBoard').createIssue(principal, autopilot.workspaceId, {
          title: `${autopilot.name} · ${run.at.slice(0, 16).replace('T', ' ')} UTC`.slice(0, 512),
          description: renderIssueDescription(autopilot, source, context),
          status: 'todo',
          assignee: autopilot.assignee,
          projectId: autopilot.projectId,
        })
        run.issueId = issue.id
      } else if (!this.runtimeOnline(agent)) {
        run.status = 'skipped'
        run.reason = 'runtime_offline'
      } else {
        const queued = await this.need('teamRuns').enqueue({
          workspaceId: autopilot.workspaceId,
          agentId: agent.id,
          trigger: { kind: 'autopilot', autopilotRunId: run.id, issueId: null },
          runtimeId: agent.runtimeId,
        })
        run.runId = queued.id
      }
    } catch (error: unknown) {
      run.status = 'failed'
      run.reason = errorReason(error)
    }
    await this.recordRun(run)
    if (run.status === 'failed') await this.maybeAutoPause(autopilot.id)
    return run
  }

  private resolveAgent(autopilot: Autopilot): AgentDefinition {
    const agents = this.need('teamAgents')
    let agentId
    if (autopilot.assignee.kind === 'agent') agentId = autopilot.assignee.agentId
    else if (autopilot.assignee.kind === 'squad') {
      const squad = agents.getSquad(autopilot.assignee.squadId)
      if (squad === undefined || squad.archived) throw new TeamError('not_found', 'assigned squad not found')
      agentId = squad.leaderAgentId
    } else throw new TeamError('invalid', 'autopilots are assigned to an agent or a squad')
    const agent = agents.getAgent(agentId)
    if (agent === undefined || agent.archived || agent.workspaceId !== autopilot.workspaceId) {
      throw new TeamError('not_found', 'assigned agent not found')
    }
    return agent
  }

  private runtimeOnline(agent: AgentDefinition): boolean {
    const runtimes = this.ctx.get('teamRuntimes')
    if (runtimes === undefined) return false
    if (agent.runtimeId !== null) return runtimes.get(agent.runtimeId)?.availability === 'online'
    return runtimes.list(agent.workspaceId).some(r => r.provider === agent.provider && r.availability === 'online')
  }

  /** Derive an AutopilotRun outcome from a terminal team run (WS-D-4: no dispatcher write-back call needed). */
  private async applyRunOutcome(run: Run): Promise<void> {
    const runs = this.domain.table('runs')
    let target: AutopilotRun | undefined
    if (run.trigger.kind === 'autopilot') target = runs.get(run.trigger.autopilotRunId)
    target ??= [...runs.entries()].map(([, r]) => r).find(r => r.runId === run.id)
    if (target === undefined && 'issueId' in run.trigger && run.trigger.issueId !== null) {
      const issueId = run.trigger.issueId
      target = [...runs.entries()].map(([, r]) => r).find(r => r.issueId === issueId && r.status === 'accepted')
    }
    if (target === undefined || target.status !== 'accepted') return
    const next: AutopilotRun = {
      ...target,
      runId: target.runId ?? run.id,
      status: run.status === 'completed' ? 'completed' : run.status === 'failed' ? 'failed' : 'skipped',
      reason: run.status === 'completed' ? null : run.status === 'failed' ? (run.failureReason ?? 'failed') : 'cancelled',
    }
    await runs.put(next.id, next)
    this.ctx.emit('team/autopilot-run', next)
    if (next.status === 'failed') await this.maybeAutoPause(next.autopilotId)
  }

  private async maybeAutoPause(autopilotId: AutopilotId): Promise<void> {
    const autopilot = this.get(autopilotId)
    if (autopilot?.status !== 'active') return
    const since = this.now() - AUTO_PAUSE_WINDOW_MS
    const finished = this.runs(autopilotId).filter(r => Date.parse(r.at) >= since && (r.status === 'completed' || r.status === 'failed'))
    const failed = finished.filter(r => r.status === 'failed').length
    if (finished.length < AUTO_PAUSE_MIN_RUNS || failed / finished.length < AUTO_PAUSE_FAILURE_RATIO) return
    const next: Autopilot = {
      ...autopilot,
      status: 'paused',
      pausedReason: `auto-paused: ${String(failed)} of ${String(finished.length)} runs failed in the last 7 days`,
    }
    await this.domain.table('autopilots').put(next.id, next)
    await this.syncCursors(next)
    this.ctx.emit('team/autopilot-changed', next)
    this.ctx.logger.warn(`team-autopilot: ${next.id} ${next.pausedReason}`)
  }

  // ── scheduler ────────────────────────────────────────────────────────────

  /** Fire every schedule trigger due at `now` (default: the clock) once; missed occurrences coalesce. */
  tick(now: number = this.now()): Promise<number> {
    return this.serialize(() => this.runDue(now))
  }

  /** Resolve after every queued operation (webhooks, run outcomes, ticks) settled. */
  whenIdle(): Promise<void> {
    return this.serialize(async () => {})
  }

  private async runDue(now: number): Promise<number> {
    let fired = 0
    const cursors = this.domain.table('cursors')
    for (const [key, cursor] of cursors.entries()) {
      if (cursor.nextAt === null || Date.parse(cursor.nextAt) > now) continue
      const autopilot = this.get(cursor.autopilotId)
      const trigger = autopilot?.triggers.find((t): t is ScheduleTrigger => t.id === cursor.triggerId && t.kind === 'schedule')
      if (autopilot?.status === 'active' && trigger?.enabled === true) {
        await this.fire(autopilot, trigger.id, 'schedule', null)
        fired++
      }
      await cursors.put(key, { ...cursor, nextAt: nextCronRun(cursor.cron, cursor.timeZone, now) })
    }
    this.armTimer()
    return fired
  }

  /** Scheduled fire instants of one autopilot's schedule triggers (UI "next run"). */
  nextRuns(autopilotId: AutopilotId): Readonly<Record<string, string | null>> {
    const out: Record<string, string | null> = {}
    for (const [, cursor] of this.domain.table('cursors').entries()) {
      if (cursor.autopilotId === autopilotId) out[cursor.triggerId] = cursor.nextAt
    }
    return out
  }

  private async syncCursors(autopilot: Autopilot): Promise<void> {
    const cursors = this.domain.table('cursors')
    const wanted = new Map<string, ScheduleTrigger>()
    if (autopilot.status === 'active') {
      for (const t of autopilot.triggers) if (t.kind === 'schedule' && t.enabled) wanted.set(cursorKey(autopilot.id, t.id), t)
    }
    for (const [key, cursor] of cursors.entries()) {
      if (cursor.autopilotId === autopilot.id && !wanted.has(key)) await cursors.delete(key)
    }
    for (const [key, trigger] of wanted) {
      const existing = cursors.get(key)
      if (existing?.cron === trigger.cron && existing.timeZone === trigger.timeZone) continue
      const next: ScheduleCursor = {
        autopilotId: autopilot.id,
        triggerId: trigger.id,
        cron: trigger.cron,
        timeZone: trigger.timeZone,
        nextAt: nextCronRun(trigger.cron, trigger.timeZone, this.now()),
      }
      await cursors.put(key, next)
    }
  }

  private armTimer(): void {
    if (!this.schedulerEnabled || this.stopping) return
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
    let earliest = Number.POSITIVE_INFINITY
    for (const [, cursor] of this.domain.table('cursors').entries()) {
      if (cursor.nextAt !== null) earliest = Math.min(earliest, Date.parse(cursor.nextAt))
    }
    if (!Number.isFinite(earliest)) return
    const delay = Math.max(0, Math.min(earliest - Date.now(), MAX_TIMER_DELAY_MS))
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.tick().catch((error: unknown) => {
        this.ctx.logger.warn(`team-autopilot: schedule tick failed: ${String(error)}`)
      })
    }, delay)
    this.timer.unref()
  }

  // ── helpers ──────────────────────────────────────────────────────────────

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const result = this.chain.then(work)
    this.chain = result.catch(() => {})
    return result
  }

  private need<K extends 'teamBoard' | 'teamRuns' | 'teamAgents' | 'teamAccess' | 'teamWorkspaces'>(name: K): Context[K] {
    const service = this.ctx.get(name)
    if (service === undefined) throw new TeamError('unavailable', `${name} is not available`)
    return service
  }

  private iso(): string {
    return new Date(this.now()).toISOString()
  }

  private newId(prefix: string): string {
    sequence = (sequence + 1) % 0x10000
    return `${prefix}_${this.now().toString(16).padStart(12, '0')}${sequence.toString(16).padStart(4, '0')}${randomBytes(4).toString('hex')}`
  }

  private validate(candidate: Autopilot): Autopilot {
    const parsed = Autopilot.safeParse(candidate)
    if (!parsed.success) throw new TeamError('invalid', parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '))
    if (parsed.data.assignee.kind === 'member') throw new TeamError('invalid', 'autopilots are assigned to an agent or a squad')
    const ids = new Set(parsed.data.triggers.map(t => t.id))
    if (ids.size !== parsed.data.triggers.length) throw new TeamError('invalid', 'trigger ids must be unique')
    return parsed.data
  }

  /** Canonicalize schedule rules; mint tokens for new webhook triggers and keep secrets of existing ones. */
  private normalizeTriggers(
    input: readonly AutopilotTriggerDraft[], existing: readonly AutopilotTrigger[], tokens: Record<string, string>,
  ): AutopilotTrigger[] {
    return input.map((trigger): AutopilotTrigger => {
      const id = (trigger.id === undefined || trigger.id === '' ? this.newId('trg') : trigger.id) as AutopilotTriggerId
      const enabled = trigger.enabled ?? true
      if (trigger.kind === 'schedule') {
        const { expression, timeZone } = normalizeCron(trigger.cron, trigger.timeZone)
        return { id, kind: 'schedule', cron: expression, timeZone, enabled }
      }
      const filters = (trigger.filters ?? []).map(f => ({ event: f.event, actions: f.actions ?? [] }))
      const previous = existing.find((t): t is WebhookTrigger => t.id === id && t.kind === 'webhook')
      if (previous !== undefined) {
        return { ...previous, filters, enabled }
      }
      // Clear tokens are minted here only; a client-supplied hash or secret reference is never trusted.
      const token = generateWebhookToken()
      tokens[id] = token
      return {
        id, kind: 'webhook', tokenHash: hashWebhookToken(token), tokenHint: webhookTokenHint(token), signingSecretRef: null, filters, enabled,
      }
    })
  }

  private replaceWebhookTrigger(autopilot: Autopilot, triggerId: string, change: (t: WebhookTrigger) => WebhookTrigger): Autopilot {
    if (!autopilot.triggers.some(t => t.id === triggerId && t.kind === 'webhook')) {
      throw new TeamError('not_found', 'webhook trigger not found')
    }
    const triggers = autopilot.triggers.map(t => t.id === triggerId && t.kind === 'webhook' ? change(t) : t)
    return { ...autopilot, triggers }
  }

  private findByToken(token: string): { autopilot: Autopilot; trigger: WebhookTrigger } | undefined {
    if (token === '' || token.length > 256) return undefined
    const hash = hashWebhookToken(token)
    for (const [, autopilot] of this.domain.table('autopilots').entries()) {
      if (autopilot.status === 'archived') continue
      const trigger = autopilot.triggers.find((t): t is WebhookTrigger => t.kind === 'webhook' && t.tokenHash === hash)
      if (trigger !== undefined) return { autopilot, trigger }
    }
    return undefined
  }

  private delivery(
    autopilot: Autopilot, trigger: WebhookTrigger, key: string | null, event: string, payload: unknown,
    response: WebhookDelivery['response'], autopilotRunId: AutopilotRunId | null,
  ): WebhookDelivery {
    return {
      id: this.newId('dl') as WebhookDeliveryId,
      autopilotId: autopilot.id,
      triggerId: trigger.id,
      idempotencyKey: key,
      event,
      payload,
      response,
      autopilotRunId,
      receivedAt: this.iso(),
    }
  }

  private async recordDelivery(delivery: WebhookDelivery): Promise<void> {
    const table = this.domain.table('deliveries')
    await table.put(delivery.id, delivery)
    const all = this.deliveries(delivery.autopilotId)
    for (const old of all.slice(MAX_DELIVERIES_PER_AUTOPILOT)) await table.delete(old.id)
  }

  private async recordRun(run: AutopilotRun): Promise<void> {
    const table = this.domain.table('runs')
    await table.put(run.id, run)
    this.ctx.emit('team/autopilot-run', run)
    const all = this.runs(run.autopilotId)
    for (const old of all.slice(MAX_RUNS_PER_AUTOPILOT)) await table.delete(old.id)
  }

  private requireAutopilot(autopilotId: AutopilotId): Autopilot {
    const autopilot = this.get(autopilotId)
    if (autopilot === undefined) throw new TeamError('not_found', 'autopilot not found')
    return autopilot
  }

  private requireUser(principal: Principal): UserId {
    if (principal.kind !== 'user') throw new TeamError('forbidden', 'only workspace members manage autopilots')
    return principal.userId
  }

  private requireMember(principal: Principal, workspaceId: WorkspaceId): UserId {
    const userId = this.requireUser(principal)
    if (this.need('teamWorkspaces').roleOf(workspaceId, userId) === undefined) {
      throw new TeamError('forbidden', 'not a member of this workspace')
    }
    return userId
  }

  private isManager(principal: Principal, autopilot: Autopilot): boolean {
    return this.ctx.get('teamAccess')?.canManageWorkspace(principal, autopilot.workspaceId) === true
  }

  /** Creator, collaborators, and workspace managers (owner/admin) edit an autopilot. */
  private requireEditor(principal: Principal, autopilot: Autopilot): void {
    const userId = this.requireMember(principal, autopilot.workspaceId)
    if (autopilot.createdBy === userId || autopilot.collaboratorIds.includes(userId) || this.isManager(principal, autopilot)) return
    throw new TeamError('forbidden', 'only the creator, collaborators, or workspace admins edit this autopilot')
  }

  /** Only the creator and workspace managers change the collaborator list. */
  private requireOwnerOrManager(principal: Principal, autopilot: Autopilot): void {
    const userId = this.requireUser(principal)
    if (autopilot.createdBy === userId || this.isManager(principal, autopilot)) return
    throw new TeamError('forbidden', 'only the creator or workspace admins change collaborators')
  }

  /** The acting member must be allowed to run the assigned agent (squads: the leader). */
  private checkAssignee(principal: Principal, autopilot: Autopilot): void {
    const agent = this.resolveAgent(autopilot)
    if (!this.need('teamAccess').canRunAgent(principal, agent)) {
      throw new TeamError('forbidden', 'you may not run the assigned agent')
    }
  }
}

function failure(httpStatus: 400 | 401 | 404 | 405 | 413 | 503, code: string, message: string): AutopilotWebhookResult {
  return { httpStatus, body: { error: { code, message } } }
}

function renderIssueDescription(
  autopilot: Autopilot, source: AutopilotRun['source'],
  context: { readonly event: string; readonly action: string | null; readonly payload: unknown } | null,
): string {
  const lines = [autopilot.runbook]
  if (context !== null) {
    let json = JSON.stringify(context.payload ?? null, null, 2)
    if (Buffer.byteLength(json, 'utf8') > ISSUE_PAYLOAD_QUOTE_BYTES) {
      json = `${Buffer.from(json, 'utf8').subarray(0, ISSUE_PAYLOAD_QUOTE_BYTES).toString('utf8')}\n… (truncated)`
    }
    const label = context.action === null ? context.event : `${context.event}.${context.action}`
    lines.push('', '---', `Triggered by ${source} event \`${label}\`.`, '', '```json', json.replaceAll('```', '`\u200b``'), '```')
  } else {
    lines.push('', '---', `Triggered by ${source}.`)
  }
  return lines.join('\n').slice(0, 256_000)
}
