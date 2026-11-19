import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { RunId } from '@deepseek-ai/dsh-team-contracts'
import { MemoryMediaPool } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { AUTO_PAUSE_MIN_RUNS } from '../src/service.ts'
import {
  ADMIN, AGENT, MEMBER, OUTSIDER, OWNER, PRIVATE_AGENT, SQUAD, WS, autopilotInput, boot, scheduleTrigger, user,
  webhookTrigger,
} from './harness.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  vi.restoreAllMocks()
})
async function env(pool?: MemoryMediaPool, now?: () => number) {
  const e = await boot(pool, now === undefined ? {} : { now })
  contexts.push(e.ctx)
  return e
}

describe('autopilot CRUD, permissions, and collaborators', () => {
  it('accepts contract trigger drafts (no id, no token material) and emits team/autopilot-changed', async () => {
    const { service, ctx } = await env()
    const seen: string[] = []
    ctx.on('team/autopilot-changed', (a) => { seen.push(a.status) })
    const { autopilot, webhookTokens } = await service.create(user(MEMBER), WS, {
      ...autopilotInput(),
      triggers: [{ kind: 'schedule', cron: '0 9 * * *', timeZone: 'UTC' }, { kind: 'webhook' }],
    })
    const [schedule, hook] = autopilot.triggers
    expect(schedule).toMatchObject({ kind: 'schedule', enabled: true, id: expect.stringMatching(/.+/) as unknown })
    expect(hook).toMatchObject({ kind: 'webhook', filters: [], enabled: true, signingSecretRef: null })
    expect(Object.keys(webhookTokens)).toEqual([hook!.id])
    // Re-sending the stored trigger list as drafts keeps the webhook token.
    const updated = await service.update(user(MEMBER), autopilot.id, { triggers: autopilot.triggers })
    expect(updated.triggers[1]).toMatchObject({ id: hook!.id, tokenHash: hook!.kind === 'webhook' ? hook!.tokenHash : '' })
    await service.archive(user(MEMBER), autopilot.id)
    expect(seen).toEqual(['active', 'active', 'archived'])
    expect(service.previewSchedule('0 9 * * *', 'UTC', 2, Date.parse('2026-10-09T10:00:00Z')))
      .toEqual(['2026-10-10T09:00:00.000Z', '2026-10-11T09:00:00.000Z'])
  })

  it('creates with canonical schedule rules and one clear token per webhook trigger', async () => {
    const { service } = await env()
    const { autopilot, webhookTokens } = await service.create(user(MEMBER), WS, autopilotInput({
      triggers: [scheduleTrigger('s', '0 9 * * 1-5', 'Asia/Shanghai'), webhookTrigger('w', { tokenHash: 'attacker-chosen-hash', signingSecretRef: 'DEEPSEEK_API_KEY' })],
    }))
    expect(autopilot).toMatchObject({ workspaceId: WS, createdBy: MEMBER, status: 'active', pausedReason: null })
    expect(Object.keys(webhookTokens)).toEqual(['w'])
    const hook = autopilot.triggers[1]!
    expect(hook.kind === 'webhook' && hook.tokenHash).not.toBe('attacker-chosen-hash')
    expect(hook.kind === 'webhook' && hook.signingSecretRef).toBeNull()
    expect(service.list(WS).map(a => a.id)).toEqual([autopilot.id])
    expect(Object.keys(service.nextRuns(autopilot.id))).toEqual(['s'])
  })

  it('rejects member assignees, unknown agents, invalid cron, outsiders, and agents the creator may not run', async () => {
    const { service } = await env()
    await expect(service.create(user(MEMBER), WS, autopilotInput({ assignee: { kind: 'member', userId: MEMBER } })))
      .rejects.toMatchObject({ code: 'invalid' })
    await expect(service.create(user(MEMBER), WS, autopilotInput({ assignee: { kind: 'agent', agentId: 'ghost' as never } })))
      .rejects.toMatchObject({ code: 'not_found' })
    await expect(service.create(user(MEMBER), WS, autopilotInput({ triggers: [scheduleTrigger('s', '61 * * * *', 'UTC')] })))
      .rejects.toMatchObject({ code: 'invalid' })
    await expect(service.create(user(OUTSIDER), WS, autopilotInput())).rejects.toMatchObject({ code: 'forbidden' })
    // Access is never bypassed by role: an admin cannot target the owner's owner-only agent.
    await expect(service.create(user(ADMIN), WS, autopilotInput({ assignee: { kind: 'agent', agentId: PRIVATE_AGENT } })))
      .rejects.toMatchObject({ code: 'forbidden' })
    await expect(service.create(user(OWNER), WS, autopilotInput({ assignee: { kind: 'agent', agentId: PRIVATE_AGENT } })))
      .resolves.toBeDefined()
    await expect(service.create({ kind: 'agent-run', agentId: AGENT, runId: 'r', workspaceId: WS }, WS, autopilotInput()))
      .rejects.toMatchObject({ code: 'forbidden' })
  })

  it('lets creator, collaborators, and admins edit; only creator/admins change collaborators', async () => {
    const { service } = await env()
    const { autopilot } = await service.create(user(MEMBER), WS, autopilotInput())
    await expect(service.update(user(OWNER), autopilot.id, { name: 'by owner' })).resolves.toMatchObject({ name: 'by owner' })
    await expect(service.update(user(ADMIN), autopilot.id, { name: 'by admin' })).resolves.toMatchObject({ name: 'by admin' })
    const other = 'u-other' as never
    const { autopilot: mine } = await service.create(user(OWNER), WS, autopilotInput())
    // A plain member who is not a collaborator cannot edit the owner's autopilot.
    await expect(service.update(user(MEMBER), mine.id, { name: 'x' })).rejects.toMatchObject({ code: 'forbidden' })
    await service.update(user(OWNER), mine.id, { collaboratorIds: [MEMBER] })
    await expect(service.update(user(MEMBER), mine.id, { name: 'collab edit' })).resolves.toMatchObject({ name: 'collab edit' })
    await expect(service.update(user(MEMBER), mine.id, { collaboratorIds: [MEMBER, other] })).rejects.toMatchObject({ code: 'forbidden' })
    await expect(service.runNow(user(MEMBER), mine.id)).resolves.toMatchObject({ source: 'manual' })
    // Immutable fields are ignored.
    const patched = await service.update(user(OWNER), mine.id, { createdBy: MEMBER, workspaceId: 'other' as never })
    expect(patched).toMatchObject({ createdBy: OWNER, workspaceId: WS })
  })

  it('pausing records a reason and resuming clears it', async () => {
    const { service } = await env()
    const { autopilot } = await service.create(user(OWNER), WS, autopilotInput())
    expect(await service.update(user(OWNER), autopilot.id, { status: 'paused' })).toMatchObject({ pausedReason: 'paused manually' })
    expect(await service.update(user(OWNER), autopilot.id, { status: 'active' })).toMatchObject({ pausedReason: null })
  })

  it('removing a webhook trigger drops its signing secret from credentials', async () => {
    const { service, fakes } = await env()
    const { autopilot } = await service.create(user(OWNER), WS, autopilotInput({ triggers: [webhookTrigger('w')] }))
    await service.setSigningSecret(user(OWNER), autopilot.id, 'w', 'long-enough-secret')
    expect(fakes.secrets.size).toBe(1)
    await service.update(user(OWNER), autopilot.id, { triggers: [] })
    expect(fakes.secrets.size).toBe(0)
    await expect(service.setSigningSecret(user(OWNER), autopilot.id, 'w', 'x'.repeat(9))).rejects.toMatchObject({ code: 'not_found' })
  })
})

describe('modes and Run now', () => {
  it('create_issue files a todo issue assigned to the autopilot assignee as its creator', async () => {
    const { service, fakes } = await env()
    const { autopilot } = await service.create(user(MEMBER), WS, autopilotInput({ assignee: { kind: 'squad', squadId: SQUAD } }))
    const run = await service.runNow(user(MEMBER), autopilot.id)
    expect(run).toMatchObject({ status: 'accepted', source: 'manual', issueId: 'issue-1', runId: null })
    expect(fakes.createIssueCalls[0]).toMatchObject({
      principal: { kind: 'user', userId: MEMBER },
      input: { status: 'todo', assignee: { kind: 'squad', squadId: SQUAD }, description: expect.stringContaining('Triage new issues.') as unknown },
    })
  })

  it('run_only enqueues for the squad leader and tracks the run outcome', async () => {
    const { service, fakes, ctx, settle } = await env()
    const events: unknown[] = []
    ctx.on('team/autopilot-run', (run) => { events.push(run.status) })
    const { autopilot } = await service.create(user(OWNER), WS, autopilotInput({ mode: 'run_only', assignee: { kind: 'squad', squadId: SQUAD } }))
    const run = await service.runNow(user(OWNER), autopilot.id)
    expect(fakes.enqueued[0]).toMatchObject({ agentId: AGENT, trigger: { kind: 'autopilot', autopilotRunId: run.id } })
    fakes.finishRun({ id: run.runId!, trigger: { kind: 'autopilot', autopilotRunId: run.id, issueId: null } }, 'completed')
    await settle()
    expect(service.runs(autopilot.id)[0]).toMatchObject({ status: 'completed' })
    expect(events).toEqual(['accepted', 'completed'])
  })

  it('create_issue runs resolve through the issue the run worked on', async () => {
    const { service, fakes, settle } = await env()
    const { autopilot } = await service.create(user(OWNER), WS, autopilotInput())
    const run = await service.runNow(user(OWNER), autopilot.id)
    fakes.finishRun({ id: 'run-x' as RunId, trigger: { kind: 'assignment', issueId: run.issueId! } }, 'failed')
    await settle()
    expect(service.runs(autopilot.id)[0]).toMatchObject({ status: 'failed', reason: 'timeout', runId: 'run-x' })
  })

  it('records a failed run (not an exception) when the board is down', async () => {
    const { service, fakes } = await env()
    const { autopilot } = await service.create(user(OWNER), WS, autopilotInput())
    fakes.boardFails = true
    expect(await service.runNow(user(OWNER), autopilot.id)).toMatchObject({ status: 'failed', reason: 'error: board down' })
  })

  it('re-checks Access at fire time with the creator as principal', async () => {
    const { service, fakes } = await env()
    const { autopilot } = await service.create(user(OWNER), WS, autopilotInput())
    fakes.agents.set(AGENT, { ...fakes.agents.get(AGENT)!, access: { mode: 'members', userIds: [] } })
    expect(await service.runNow(user(OWNER), autopilot.id)).toMatchObject({ status: 'failed', reason: expect.stringContaining('forbidden') as unknown })
  })
})

describe('auto-pause', () => {
  it('pauses at ≥50 finished runs with ≥90% failures within 7 days, not before', async () => {
    let clock = Date.parse('2026-10-01T00:00:00Z')
    const { service, fakes, ctx } = await env(undefined, () => clock)
    const { autopilot } = await service.create(user(OWNER), WS, autopilotInput())
    // 5 successes (completed through the run queue), then failures.
    for (let i = 0; i < 5; i++) {
      const run = await service.runNow(user(OWNER), autopilot.id)
      fakes.finishRun({ id: `ok-${String(i)}` as RunId, trigger: { kind: 'assignment', issueId: run.issueId! } }, 'completed')
      await service.whenIdle()
      clock += 1000
    }
    fakes.boardFails = true
    for (let i = 0; i < AUTO_PAUSE_MIN_RUNS - 6; i++) {
      await service.runNow(user(OWNER), autopilot.id)
      clock += 1000
    }
    expect(service.get(autopilot.id)?.status).toBe('active') // 49 finished runs
    const changed: string[] = []
    ctx.on('team/autopilot-changed', (a) => { changed.push(`${a.status}:${a.pausedReason ?? ''}`) })
    await service.runNow(user(OWNER), autopilot.id) // 50th: 45/50 = 90%
    expect(service.get(autopilot.id)).toMatchObject({ status: 'paused', pausedReason: expect.stringContaining('45 of 50') as unknown })
    expect(changed).toEqual([expect.stringMatching(/^paused:auto-paused: 45 of 50/) as unknown])
  })

  it('ignores runs older than the 7-day window', async () => {
    let clock = Date.parse('2026-10-01T00:00:00Z')
    const { service, fakes } = await env(undefined, () => clock)
    const { autopilot } = await service.create(user(OWNER), WS, autopilotInput())
    fakes.boardFails = true
    for (let i = 0; i < 49; i++) await service.runNow(user(OWNER), autopilot.id)
    clock += 8 * 24 * 60 * 60 * 1000
    await service.runNow(user(OWNER), autopilot.id)
    expect(service.get(autopilot.id)?.status).toBe('active')
  })
})

describe('schedule triggers', () => {
  it('fires due cursors once (coalescing missed occurrences) and survives a restart', async () => {
    const pool = new MemoryMediaPool()
    let clock = Date.parse('2026-10-09T23:00:00Z') // 07:00 Asia/Shanghai on 10 Oct
    const first = await env(pool, () => clock)
    const { autopilot } = await first.service.create(user(OWNER), WS, autopilotInput({
      triggers: [scheduleTrigger('daily', '0 9 * * *', 'Asia/Shanghai')],
    }))
    expect(first.service.nextRuns(autopilot.id)).toEqual({ daily: '2026-10-10T01:00:00.000Z' })
    expect(await first.service.tick(clock)).toBe(0)
    await first.ctx.fiber.dispose()

    // Three days later the restarted service catches up with one fire, not three, and the
    // cursor moves to the next future occurrence.
    clock = Date.parse('2026-10-13T02:00:00Z')
    const second = await env(pool, () => clock)
    expect(await second.service.tick(clock)).toBe(0)
    expect(second.service.runs(autopilot.id)).toMatchObject([{ source: 'schedule', triggerId: 'daily', status: 'accepted' }])
    expect(second.service.nextRuns(autopilot.id)).toEqual({ daily: '2026-10-14T01:00:00.000Z' })
  })

  it('drops the cursor while paused and re-arms from now on resume', async () => {
    let clock = Date.parse('2026-10-09T00:00:00Z')
    const { service } = await env(undefined, () => clock)
    const { autopilot } = await service.create(user(OWNER), WS, autopilotInput({ triggers: [scheduleTrigger('h', '0 * * * *', 'UTC')] }))
    await service.update(user(OWNER), autopilot.id, { status: 'paused' })
    expect(service.nextRuns(autopilot.id)).toEqual({})
    clock = Date.parse('2026-10-09T05:30:00Z')
    await service.update(user(OWNER), autopilot.id, { status: 'active' })
    expect(service.nextRuns(autopilot.id)).toEqual({ h: '2026-10-09T06:00:00.000Z' })
    expect(service.previewSchedule('0 * * * *', 'UTC', 2, clock)).toEqual(['2026-10-09T06:00:00.000Z', '2026-10-09T07:00:00.000Z'])
  })
})
