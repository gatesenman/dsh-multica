import { afterEach, describe, expect, it, vi } from 'vitest'
import { AUTO_RETRYABLE_REASONS, RUN_TRANSITIONS, RunFailureReason, RunStatus } from '@deepseek-ai/dsh-team-contracts'
import type { AgentDefinition, CommentId, IssueId, Run, RunId, RuntimeId } from '@deepseek-ai/dsh-team-contracts'
import { MemoryMediaPool } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { agentInput, ALICE, asUser, bootTeam, OUTSIDER, OWNER, WS } from '../../team-dispatch/tests/fakes.ts'
import { canTransition, mergeTriggers, TeamRunQueueService } from '../src/index.ts'

type Team = Awaited<ReturnType<typeof bootTeam>>
let team: Team | undefined

afterEach(async () => {
  vi.useRealTimers()
  await team?.dispose()
  team = undefined
})

const RT1 = 'rt-1' as RuntimeId
const RT2 = 'rt-2' as RuntimeId
const issue = (n: number) => `issue-${n}` as IssueId
const cid = (s: string) => s as CommentId

type RunsConfig = NonNullable<NonNullable<Parameters<typeof bootTeam>[0]>['runs']>

async function boot(runs: RunsConfig = {}, pool?: MemoryMediaPool) {
  team = await bootTeam({ withoutDispatch: true, runs, ...(pool === undefined ? {} : { pool }) })
  team.fakes.runtimes.add(RT1)
  team.fakes.runtimes.add(RT2, { maxConcurrentRuns: 20 })
  return team
}

async function mkAgent(t: Team, name: string, patch: Partial<AgentDefinition> = {}) {
  return t.agents.createAgent(asUser(OWNER), WS, agentInput(name, patch))
}

const queue = (t: Team) => t.runs as TeamRunQueueService

/** Drive a fresh run into `status` through the public API. */
async function runIn(t: Team, agent: AgentDefinition, status: RunStatus, n: number): Promise<Run> {
  if (status === 'deferred') {
    return t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'assignment', issueId: issue(n) }, notBefore: new Date(Date.now() + 3_600_000).toISOString() })
  }
  // A private pinned runtime per case keeps earlier queued cases out of this claim.
  const runtimeId = `rt-case-${n}` as RuntimeId
  const run = await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'assignment', issueId: issue(n) }, runtimeId })
  if (status === 'queued') return run
  if (status === 'cancelled') return t.runs.cancel(asUser(OWNER), run.id)
  if (status === 'failed') return t.runs.fail(run.id, 'agent_error.unknown', 'boom')
  const [claimed] = await t.runs.claim([runtimeId], 1)
  expect(claimed?.id).toBe(run.id)
  if (status === 'dispatched') return claimed!
  if (status === 'waiting_local_directory') return t.runs.markWaitingDirectory(run.id, '/w')
  const running = await t.runs.markRunning(run.id, { workdir: '/w', backendSessionRef: 's1' })
  if (status === 'running') return running
  return t.runs.complete(run.id, { resultSummary: 'ok', usage: null, backendSessionRef: null })
}

describe('RUN_TRANSITIONS table', () => {
  const statuses = RunStatus.options
  it.each(statuses.flatMap(from => statuses.map(to => [from, to] as const)))('%s → %s matches the contract', (from, to) => {
    expect(canTransition(from, to)).toBe(RUN_TRANSITIONS[from].includes(to))
  })

  const ops = {
    waiting_local_directory: (t: Team, id: RunId) => t.runs.markWaitingDirectory(id, '/w'),
    running: (t: Team, id: RunId) => t.runs.markRunning(id, { workdir: '/w', backendSessionRef: null }),
    completed: (t: Team, id: RunId) => t.runs.complete(id, { resultSummary: null, usage: null, backendSessionRef: null }),
    failed: (t: Team, id: RunId) => t.runs.fail(id, 'agent_error.unknown', 'x'),
    cancelled: (t: Team, id: RunId) => t.runs.cancel(asUser(OWNER), id),
  } as const
  const cases = statuses.flatMap(from => (Object.keys(ops) as (keyof typeof ops)[]).map(to => [from, to] as const))

  it('enforces every (status, operation) pair through the queue API', { timeout: 60_000 }, async () => {
    const t = await boot()
    const agent = await mkAgent(t, 'Table', { maxConcurrentRuns: 64 })
    let n = 0
    for (const [from, to] of cases) {
      const run = await runIn(t, agent, from, ++n)
      expect(run.status).toBe(from)
      const attempt = ops[to](t, run.id)
      if (RUN_TRANSITIONS[from].includes(to)) {
        await expect(attempt, `${from} → ${to}`).resolves.toMatchObject({ status: to })
      } else {
        await expect(attempt, `${from} → ${to}`).rejects.toMatchObject({ code: 'conflict' })
      }
    }
  })
})

describe('claim concurrency', () => {
  it('honours the agent limit', async () => {
    const t = await boot()
    const agent = await mkAgent(t, 'Two', { maxConcurrentRuns: 2 })
    for (let i = 1; i <= 5; i++) await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'assignment', issueId: issue(i) } })
    const first = await t.runs.claim([RT1, RT2], 10)
    expect(first).toHaveLength(2)
    expect(await t.runs.claim([RT1, RT2], 10)).toHaveLength(0)
    await t.runs.markRunning(first[0]!.id, { workdir: '/w', backendSessionRef: null })
    await t.runs.complete(first[0]!.id, { resultSummary: null, usage: null, backendSessionRef: null })
    expect(await t.runs.claim([RT1, RT2], 10)).toHaveLength(1)
  })

  it('honours the runtime limit and FIFO order', async () => {
    const t = await boot()
    t.fakes.runtimes.add('rt-small', { maxConcurrentRuns: 3 })
    const a = await mkAgent(t, 'A')
    const b = await mkAgent(t, 'B')
    const ids: RunId[] = []
    for (let i = 1; i <= 5; i++) {
      const run = await t.runs.enqueue({ workspaceId: WS, agentId: (i % 2 ? a : b).id, trigger: { kind: 'assignment', issueId: issue(i) } })
      ids.push(run.id)
    }
    const claimed = await t.runs.claim(['rt-small' as RuntimeId], 10)
    expect(claimed.map(r => r.id)).toEqual(ids.slice(0, 3))
    expect(claimed.every(r => r.runtimeId === 'rt-small' && r.status === 'dispatched')).toBe(true)
  })

  it('never double-claims under concurrent claimers', async () => {
    const t = await boot()
    const agents = [await mkAgent(t, 'P1'), await mkAgent(t, 'P2'), await mkAgent(t, 'P3')]
    for (let i = 1; i <= 12; i++) {
      await t.runs.enqueue({ workspaceId: WS, agentId: agents[i % 3]!.id, trigger: { kind: 'assignment', issueId: issue(i) } })
    }
    const batches = await Promise.all([t.runs.claim([RT1], 4), t.runs.claim([RT2], 4), t.runs.claim([RT1, RT2], 4), t.runs.claim([RT2], 4)])
    const all = batches.flat().map(r => r.id)
    expect(new Set(all).size).toBe(all.length)
    expect(all).toHaveLength(12)
  })

  it('respects pinning, provider, workspace, and private-runtime ownership', async () => {
    const t = await boot()
    t.fakes.runtimes.add('rt-codex', { provider: 'codex' })
    t.fakes.runtimes.add('rt-private', { visibility: 'private', ownerId: ALICE })
    t.fakes.runtimes.add('rt-offline', { availability: 'offline' })
    const pinned = await mkAgent(t, 'Pinned', { runtimeId: RT2 })
    const free = await mkAgent(t, 'Free')
    const r1 = await t.runs.enqueue({ workspaceId: WS, agentId: pinned.id, trigger: { kind: 'assignment', issueId: issue(1) } })
    const r2 = await t.runs.enqueue({ workspaceId: WS, agentId: free.id, trigger: { kind: 'assignment', issueId: issue(2) } })
    expect(r1.runtimeId).toBe(RT2)
    for (const rt of ['rt-codex', 'rt-private', 'rt-offline', 'rt-unknown']) expect(await t.runs.claim([rt as RuntimeId], 5)).toEqual([])
    expect((await t.runs.claim([RT1], 5)).map(r => r.id)).toEqual([r2.id])
    expect((await t.runs.claim([RT2], 5)).map(r => r.id)).toEqual([r1.id])
  })

  it('announces claimable runs to eligible runtimes', async () => {
    const t = await boot()
    const agent = await mkAgent(t, 'Loud')
    await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'assignment', issueId: issue(1) } })
    expect(t.fakes.runtimes.notifications.map(n => [n.runtimeId, n.notification.method])).toEqual([[RT1, 'runs.available'], [RT2, 'runs.available']])
  })
})

describe('dedup and coalescing', () => {
  it('keeps one queued run per agent + issue and unions comment ids', async () => {
    const t = await boot()
    const agent = await mkAgent(t, 'Dedup')
    const other = await mkAgent(t, 'Other')
    const a = await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'mention', issueId: issue(1), commentIds: [cid('c1')] } })
    const b = await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'reply', issueId: issue(1), commentIds: [cid('c2'), cid('c1')] } })
    const c = await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'assignment', issueId: issue(1) } })
    expect(b.id).toBe(a.id)
    expect(c.id).toBe(a.id)
    expect(t.runs.get(a.id)!.trigger).toEqual({ kind: 'mention', issueId: issue(1), commentIds: ['c1', 'c2'] })
    const d = await t.runs.enqueue({ workspaceId: WS, agentId: other.id, trigger: { kind: 'mention', issueId: issue(1), commentIds: [cid('c3')] } })
    const e = await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'mention', issueId: issue(2), commentIds: [cid('c4')] } })
    expect(new Set([a.id, d.id, e.id]).size).toBe(3)
  })

  it('opens a new queued run once the previous one is dispatched', async () => {
    const t = await boot()
    const agent = await mkAgent(t, 'Next')
    const a = await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'assignment', issueId: issue(1) } })
    await t.runs.claim([RT1], 1)
    const b = await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'mention', issueId: issue(1), commentIds: [cid('c9')] } })
    expect(b.id).not.toBe(a.id)
    expect(b.status).toBe('queued')
  })

  it('does not coalesce chat runs', async () => {
    const t = await boot()
    const agent = await mkAgent(t, 'Chatty')
    const trigger = (m: string) => ({ kind: 'chat' as const, chatSessionId: 'chat-1' as never, messageId: m })
    const a = await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: trigger('m1') })
    const b = await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: trigger('m2') })
    expect(a.id).not.toBe(b.id)
  })

  it('upgrades an assignment to a reply when comments coalesce into it', () => {
    expect(mergeTriggers({ kind: 'assignment', issueId: issue(1) }, { kind: 'mention', issueId: issue(1), commentIds: [cid('x')] }))
      .toEqual({ kind: 'reply', issueId: issue(1), commentIds: ['x'] })
  })

  it('refuses archived agents and cross-workspace enqueues', async () => {
    const t = await boot()
    const agent = await mkAgent(t, 'Gone')
    await expect(t.runs.enqueue({ workspaceId: 'ws-2' as never, agentId: agent.id, trigger: { kind: 'assignment', issueId: issue(1) } }))
      .rejects.toMatchObject({ code: 'invalid' })
    await t.agents.setArchived(asUser(OWNER), agent.id, true)
    await expect(t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'assignment', issueId: issue(1) } }))
      .rejects.toMatchObject({ code: 'conflict' })
  })
})

describe('auto-retry', () => {
  const reasons = RunFailureReason.options
  it.each(reasons)('%s retries iff auto-retryable', async (reason) => {
    const t = await boot()
    const agent = await mkAgent(t, 'Retry')
    const run = await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'assignment', issueId: issue(1) } })
    await t.runs.claim([RT1], 1)
    await t.runs.fail(run.id, reason, 'x')
    const all = t.runs.list({ workspaceId: WS, agentId: agent.id }).items
    if (AUTO_RETRYABLE_REASONS.has(reason)) {
      expect(all).toHaveLength(2)
      const retry = all.find(r => r.id !== run.id)!
      expect(retry).toMatchObject({ status: 'queued', attempt: 2, trigger: run.trigger })
    } else {
      expect(all).toHaveLength(1)
    }
  })

  it.each([[1, 1], [2, 2], [3, 3], [5, 5]])('maxAttempts=%i yields %i attempts in total', async (maxAttempts, total) => {
    const t = await boot({ maxAttempts })
    const agent = await mkAgent(t, 'Ceiling')
    await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'assignment', issueId: issue(1) } })
    for (let i = 0; i < 10; i++) {
      const [claimed] = await t.runs.claim([RT1], 1)
      if (claimed === undefined) break
      await t.runs.fail(claimed.id, 'timeout', 'slow')
    }
    const all = t.runs.list({ workspaceId: WS, agentId: agent.id }).items
    expect(all).toHaveLength(total)
    expect(all.map(r => r.attempt).sort()).toEqual(Array.from({ length: total }, (_, i) => i + 1))
    expect(all.every(r => r.status === 'failed')).toBe(true)
  })

  it('defers a retry until the delay passes', async () => {
    const t = await boot({ retryDelayMs: 60_000 })
    const agent = await mkAgent(t, 'Later')
    const run = await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'assignment', issueId: issue(1) } })
    await t.runs.claim([RT1], 1)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now())
    await t.runs.fail(run.id, 'runtime_offline', 'gone')
    const retry = t.runs.list({ workspaceId: WS, agentId: agent.id, active: true }).items[0]!
    expect(retry.status).toBe('deferred')
    expect(await t.runs.claim([RT1], 1)).toEqual([])
    vi.setSystemTime(Date.now() + 61_000)
    expect((await t.runs.claim([RT1], 1)).map(r => r.id)).toEqual([retry.id])
  })
})

describe('expiry and timeouts', () => {
  it('expires queued runs without retrying them', async () => {
    const t = await boot({ queuedExpiryMs: 5_000 })
    const agent = await mkAgent(t, 'Stale')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now())
    const run = await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'assignment', issueId: issue(1) }, runtimeId: 'rt-none' as RuntimeId })
    vi.setSystemTime(Date.now() + 6_000)
    await queue(t).sweep()
    expect(t.runs.get(run.id)).toMatchObject({ status: 'failed', failureReason: 'queued_expired' })
    expect(t.runs.list({ workspaceId: WS, active: true }).items).toEqual([])
  })

  it('fails dispatched runs that never start (runtime_offline, retried)', async () => {
    const t = await boot({ dispatchedTimeoutMs: 5_000 })
    const agent = await mkAgent(t, 'Lost')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now())
    const run = await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'assignment', issueId: issue(1) } })
    await t.runs.claim([RT1], 1)
    vi.setSystemTime(Date.now() + 6_000)
    await queue(t).sweep()
    expect(t.runs.get(run.id)).toMatchObject({ status: 'failed', failureReason: 'runtime_offline' })
    expect(t.runs.list({ workspaceId: WS, active: true }).items[0]).toMatchObject({ attempt: 2, status: 'queued', runtimeId: null })
  })
})

describe('issue hand-back on failure', () => {
  it('moves in_progress → todo only when nothing else is active', async () => {
    const t = await boot()
    const a = await mkAgent(t, 'Fails')
    const b = await mkAgent(t, 'Busy')
    const iss = await t.fakes.board.createIssue(asUser(OWNER), WS, { title: 'x', status: 'in_progress' })
    const ra = await t.runs.enqueue({ workspaceId: WS, agentId: a.id, trigger: { kind: 'assignment', issueId: iss.id } })
    const rb = await t.runs.enqueue({ workspaceId: WS, agentId: b.id, trigger: { kind: 'mention', issueId: iss.id, commentIds: [cid('c')] } })
    await t.runs.fail(ra.id, 'agent_error.unknown', 'x')
    expect(t.fakes.board.getIssue(iss.id)!.status).toBe('in_progress')
    await t.runs.fail(rb.id, 'agent_error.unknown', 'x')
    expect(t.fakes.board.getIssue(iss.id)!.status).toBe('todo')
  })

  it('keeps the status while an auto-retry is pending', async () => {
    const t = await boot()
    const a = await mkAgent(t, 'Flaky')
    const iss = await t.fakes.board.createIssue(asUser(OWNER), WS, { title: 'x', status: 'in_progress' })
    const run = await t.runs.enqueue({ workspaceId: WS, agentId: a.id, trigger: { kind: 'assignment', issueId: iss.id } })
    await t.runs.fail(run.id, 'agent_error.provider_network', 'x')
    expect(t.fakes.board.getIssue(iss.id)!.status).toBe('in_progress')
  })
})

describe('cancel, retry, steer', () => {
  it('cancels with Access and notifies the runtime of a dispatched run', async () => {
    const t = await boot()
    const agent = await mkAgent(t, 'Stop', { access: { mode: 'owner-only' } })
    const run = await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'assignment', issueId: issue(1) } })
    await t.runs.claim([RT1], 1)
    await expect(t.runs.cancel(asUser(OUTSIDER), run.id)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(t.runs.cancel(asUser(ALICE), run.id)).rejects.toMatchObject({ code: 'forbidden' })
    expect(await t.runs.cancel(asUser(OWNER), run.id)).toMatchObject({ status: 'cancelled', failureReason: 'cancelled' })
    expect(t.fakes.runtimes.notifications.at(-1)).toEqual({ runtimeId: RT1, notification: { method: 'run.cancel', params: { runId: run.id } } })
  })

  it('retries a failed run with a retry trigger that still resolves to the issue', async () => {
    const t = await boot()
    const agent = await mkAgent(t, 'Again')
    const run = await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'assignment', issueId: issue(7) } })
    await expect(t.runs.retry(asUser(OWNER), run.id)).rejects.toMatchObject({ code: 'conflict' })
    await t.runs.fail(run.id, 'agent_error.unknown', 'x')
    const again = await t.runs.retry(asUser(OWNER), run.id)
    expect(again).toMatchObject({ status: 'queued', trigger: { kind: 'retry', previousRunId: run.id } })
    expect(t.runs.list({ workspaceId: WS, issueId: issue(7), active: true }).items.map(r => r.id)).toEqual([again.id])
    // A retry coalesces with a queued run for the same agent + issue.
    const third = await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'assignment', issueId: issue(7) } })
    expect(third.id).toBe(again.id)
  })

  it('steers only running runs', async () => {
    const t = await boot()
    const agent = await mkAgent(t, 'Steer')
    const run = await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'assignment', issueId: issue(1) } })
    expect(await t.runs.steer(asUser(OWNER), run.id, 'hi')).toBe(false)
    await t.runs.claim([RT1], 1)
    await t.runs.markRunning(run.id, { workdir: '/w', backendSessionRef: 's' })
    expect(await t.runs.steer(asUser(OWNER), run.id, 'focus on tests')).toBe(true)
    expect(t.fakes.runtimes.notifications.at(-1)!.notification).toEqual({ method: 'run.steer', params: { runId: run.id, text: 'focus on tests' } })
  })
})

describe('events and durability', () => {
  it('appends the execution log and reads after an index', async () => {
    const t = await boot()
    const agent = await mkAgent(t, 'Log')
    const run = await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'assignment', issueId: issue(1) } })
    const at = new Date().toISOString()
    const seen: number[] = []
    t.ctx.on('team/run-events', (_run, events) => { seen.push(events.length) })
    await t.runs.appendEvents(run.id, [{ type: 'assistant-text', text: 'a', at }, { type: 'assistant-text', text: 'b', at }])
    await t.runs.appendEvents(run.id, [{ type: 'assistant-text', text: 'c', at }])
    expect(t.runs.events(run.id).map(e => (e as { text: string }).text)).toEqual(['a', 'b', 'c'])
    expect(t.runs.events(run.id, { afterIndex: 1 }).map(e => (e as { text: string }).text)).toEqual(['c'])
    expect(seen).toEqual([2, 1])
  })

  it('emits run-changed after the write and survives a restart', async () => {
    const pool = new MemoryMediaPool()
    let t = await boot({}, pool)
    const agent = await mkAgent(t, 'Durable')
    const changes: [string, string | undefined][] = []
    t.ctx.on('team/run-changed', (run, previous) => {
      expect(t.runs.get(run.id)).toEqual(run)
      changes.push([run.status, previous?.status])
    })
    const run = await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'assignment', issueId: issue(1) } })
    await t.runs.claim([RT1], 1)
    expect(changes).toEqual([['queued', undefined], ['dispatched', 'queued']])
    await t.dispose()
    t = await boot({}, pool)
    expect(t.agents.getAgent(agent.id)?.name).toBe('Durable')
    expect(t.runs.get(run.id)).toMatchObject({ status: 'dispatched', runtimeId: RT1 })
  })
})
