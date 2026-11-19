import { afterEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_TIMING, type DaemonNotification, type DaemonRequest, type Principal, type RunId, type RuntimeId } from '@deepseek-ai/dsh-team-contracts'
import { availabilityAt } from '../src/availability.ts'
import { agent, mountHost, OWNER, WORKSPACE, type Host } from './fakes.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(hosts.splice(0).map(host => host.ctx.fiber.dispose()))
})

const daemon = (machineId: string, userId: string = OWNER): Principal => ({ kind: 'daemon', userId, machineId } as Principal)

function register(machineId: string, provider: 'dsh' | 'codex' = 'dsh'): DaemonRequest {
  return {
    method: 'register',
    params: {
      machineId, machineLabel: machineId, daemonVersion: 't', workspaceIds: [WORKSPACE], maxConcurrentRuns: 4,
      backends: [{ provider, cliVersion: null, models: [], profileName: null }],
    },
  } as unknown as DaemonRequest
}

async function host(): Promise<Host> {
  const mounted = await mountHost()
  hosts.push(mounted)
  mounted.agents.agents.set('a1', agent('a1'))
  return mounted
}

describe('availability rule', () => {
  it('tolerates one missed heartbeat, then degrades to unstable and offline', () => {
    const timing = RUNTIME_TIMING
    expect(availabilityAt(undefined, 0, timing)).toBe('offline')
    expect(availabilityAt(0, 2 * timing.heartbeatIntervalMs, timing)).toBe('online')
    expect(availabilityAt(0, 2 * timing.heartbeatIntervalMs + 1, timing)).toBe('unstable')
    expect(availabilityAt(0, timing.offlineAfterMs, timing)).toBe('offline')
  })
})

describe('TeamRuntimeService', () => {
  it('registers runtimes per machine × backend × workspace, private by default', async () => {
    const { registry } = await host()
    const result = await registry.handleDaemonRequest(daemon('m1'), register('m1')) as { runtimes: { id: RuntimeId; visibility: string }[] }
    expect(result.runtimes).toHaveLength(1)
    expect(result.runtimes[0]?.visibility).toBe('private')
    expect(registry.list(WORKSPACE).map(runtime => runtime.availability)).toEqual(['online'])
    // Same tuple → same id.
    const again = await registry.handleDaemonRequest(daemon('m1'), register('m1')) as { runtimes: { id: RuntimeId }[] }
    expect(again.runtimes[0]?.id).toBe(result.runtimes[0]?.id)
    await expect(registry.handleDaemonRequest(daemon('m2'), register('m1'))).rejects.toThrow(/bound to another machine/)
    await expect(registry.handleDaemonRequest(daemon('m1', 'u_other'), register('m1'))).rejects.toThrow(/another user/)
    await expect(registry.handleDaemonRequest({ kind: 'user', userId: OWNER } as Principal, register('m1'))).rejects.toThrow(/daemon credentials/)
  })

  it('derives online → unstable → offline from heartbeats on a fake clock and fails runs of an offline runtime', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date('2026-10-10T00:00:00Z') })
    const { registry, runs } = await host()
    const { runtimes } = await registry.handleDaemonRequest(daemon('m1'), register('m1')) as { runtimes: { id: RuntimeId }[] }
    const runtimeId = runtimes[0]?.id as RuntimeId
    const run = await runs.enqueue({ agentId: 'a1' as never })
    await registry.handleDaemonRequest(daemon('m1'), { method: 'claim', params: { runtimeIds: [runtimeId], slots: 1 } } as unknown as DaemonRequest)
    await registry.handleDaemonRequest(daemon('m1'), { method: 'run.started', params: { runId: run.id, workdir: '/w', backendSessionRef: null } } as unknown as DaemonRequest)

    await vi.advanceTimersByTimeAsync(RUNTIME_TIMING.heartbeatIntervalMs * 2)
    expect(registry.get(runtimeId)?.availability).toBe('online')
    await registry.handleDaemonRequest(daemon('m1'), { method: 'heartbeat', params: { machineId: 'm1', activeRunIds: [run.id] } } as unknown as DaemonRequest)
    await vi.advanceTimersByTimeAsync(RUNTIME_TIMING.heartbeatIntervalMs * 3)
    expect(registry.get(runtimeId)?.availability).toBe('unstable')
    expect(runs.get(run.id)?.status).toBe('running')

    await vi.advanceTimersByTimeAsync(RUNTIME_TIMING.offlineAfterMs)
    expect(registry.get(runtimeId)?.availability).toBe('offline')
    // The sweep awaits durable writes (real IO); runtime_offline is retryable, so attempt 1 of 2 is requeued.
    await vi.waitFor(() => expect(runs.get(run.id)?.status).toBe('queued'))
    expect(runs.get(run.id)?.failureReason).toBe('runtime_offline')
  })

  it('fails a dispatched run that never starts with timeout', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    const { registry, runs, dispatch } = await host()
    const { runtimes } = await registry.handleDaemonRequest(daemon('m1'), register('m1')) as { runtimes: { id: RuntimeId }[] }
    const run = await runs.enqueue({ agentId: 'a1' as never })
    await registry.handleDaemonRequest(daemon('m1'), { method: 'claim', params: { runtimeIds: [runtimes[0]?.id], slots: 1 } } as unknown as DaemonRequest)
    for (let elapsed = 0; elapsed <= RUNTIME_TIMING.dispatchedTimeoutMs; elapsed += RUNTIME_TIMING.heartbeatIntervalMs) {
      await registry.handleDaemonRequest(daemon('m1'), { method: 'heartbeat', params: { machineId: 'm1', activeRunIds: [] } } as unknown as DaemonRequest)
      await vi.advanceTimersByTimeAsync(RUNTIME_TIMING.heartbeatIntervalMs)
    }
    // timeout is retryable once.
    await vi.waitFor(() => expect(runs.get(run.id)?.failureReason).toBe('timeout'))
    expect(dispatch.writtenBack).toHaveLength(0)
  })

  it('heartbeat without an acknowledged run fails it with runtime_recovery; unknown machine gets not_found', async () => {
    const { registry, runs } = await host()
    await expect(registry.handleDaemonRequest(daemon('m9'), { method: 'heartbeat', params: { machineId: 'm9', activeRunIds: [] } } as unknown as DaemonRequest))
      .rejects.toMatchObject({ code: 'not_found' })
    const { runtimes } = await registry.handleDaemonRequest(daemon('m1'), register('m1')) as { runtimes: { id: RuntimeId }[] }
    const run = await runs.enqueue({ agentId: 'a1' as never })
    await registry.handleDaemonRequest(daemon('m1'), { method: 'claim', params: { runtimeIds: [runtimes[0]?.id], slots: 1 } } as unknown as DaemonRequest)
    await registry.handleDaemonRequest(daemon('m1'), { method: 'run.started', params: { runId: run.id, workdir: '/w', backendSessionRef: null } } as unknown as DaemonRequest)
    await registry.handleDaemonRequest(daemon('m1'), { method: 'heartbeat', params: { machineId: 'm1', activeRunIds: [] } } as unknown as DaemonRequest)
    expect(runs.get(run.id)?.failureReason).toBe('runtime_recovery')
  })

  it('never hands one run to two daemons, even when claims interleave', async () => {
    const { registry, runs } = await host()
    const a = await registry.handleDaemonRequest(daemon('m1'), register('m1')) as { runtimes: { id: RuntimeId }[] }
    const b = await registry.handleDaemonRequest(daemon('m2'), register('m2')) as { runtimes: { id: RuntimeId }[] }
    for (let i = 0; i < 12; i++) await runs.enqueue({ agentId: 'a1' as never })
    const claims = await Promise.all(Array.from({ length: 8 }, (_, i) => {
      const [machine, ids] = i % 2 === 0 ? ['m1', a.runtimes] : ['m2', b.runtimes]
      return registry.handleDaemonRequest(daemon(machine), { method: 'claim', params: { runtimeIds: ids.map(r => r.id), slots: 3 } } as unknown as DaemonRequest)
    })) as { assignments: { run: { id: RunId } }[] }[]
    const ids = claims.flatMap(claim => claim.assignments.map(assignment => assignment.run.id))
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toHaveLength(8) // 4 per machine (maxConcurrentRuns)
    for (const runIds of runs.claimedBy.values()) expect(runIds).toHaveLength(1)
    // A machine may not report on a run dispatched to the other.
    const foreign = claims[1]?.assignments[0]?.run.id
    await expect(registry.handleDaemonRequest(daemon('m1'), { method: 'run.started', params: { runId: foreign, workdir: '/w', backendSessionRef: null } } as unknown as DaemonRequest))
      .rejects.toThrow()
  })

  it('pushes runs.available to eligible machines and forwards cancel and steer', async () => {
    const { registry, runs } = await host()
    await registry.handleDaemonRequest(daemon('m1'), register('m1'))
    await registry.handleDaemonRequest(daemon('m2'), register('m2', 'codex'))
    const m1: DaemonNotification[] = []
    const m2: DaemonNotification[] = []
    registry.attachDaemon(daemon('m1') as never, 'm1', n => m1.push(n))
    registry.attachDaemon(daemon('m2') as never, 'm2', n => m2.push(n))
    const run = await runs.enqueue({ agentId: 'a1' as never })
    expect(m1.map(n => n.method)).toEqual(['runs.available'])
    expect(m2).toEqual([]) // codex runtime is not eligible for a dsh agent
    const { assignments } = await registry.handleDaemonRequest(daemon('m1'), {
      method: 'claim', params: { runtimeIds: registry.list(WORKSPACE).filter(r => r.machineId === 'm1').map(r => r.id), slots: 1 },
    } as unknown as DaemonRequest) as { assignments: unknown[] }
    expect(assignments).toHaveLength(1)
    await runs.steer({ kind: 'user', userId: OWNER } as Principal, run.id, 'focus')
    await runs.cancel({ kind: 'user', userId: OWNER } as Principal, run.id)
    expect(m1.slice(1)).toEqual([
      { method: 'run.steer', params: { runId: run.id, text: 'focus' } },
      { method: 'run.cancel', params: { runId: run.id } },
    ])
    // A late completion after cancel is acknowledged without changing the run.
    await registry.handleDaemonRequest(daemon('m1'), { method: 'run.completed', params: { runId: run.id, resultSummary: 'x', usage: null, backendSessionRef: null } } as unknown as DaemonRequest)
    expect(runs.get(run.id)?.status).toBe('cancelled')
  })

  it('completes runs, writes back, and enforces private visibility', async () => {
    const { registry, runs, agents, dispatch } = await host()
    agents.agents.set('foreign', agent('foreign', 'dsh', { ownerId: 'u_other' as never }))
    const { runtimes } = await registry.handleDaemonRequest(daemon('m1'), register('m1')) as { runtimes: { id: RuntimeId }[] }
    const runtimeId = runtimes[0]?.id as RuntimeId
    const blocked = await runs.enqueue({ agentId: 'foreign' as never })
    const mine = await runs.enqueue({ agentId: 'a1' as never })
    const { assignments } = await registry.handleDaemonRequest(daemon('m1'), { method: 'claim', params: { runtimeIds: [runtimeId], slots: 4 } } as unknown as DaemonRequest) as { assignments: { run: { id: RunId } }[] }
    expect(assignments.map(a => a.run.id)).toEqual([mine.id])
    expect(runs.get(blocked.id)?.failureReason).toBe('agent_blocked')
    await registry.handleDaemonRequest(daemon('m1'), { method: 'run.started', params: { runId: mine.id, workdir: '/w', backendSessionRef: 's' } } as unknown as DaemonRequest)
    await registry.handleDaemonRequest(daemon('m1'), { method: 'run.completed', params: { runId: mine.id, resultSummary: 'ok', usage: null, backendSessionRef: 's' } } as unknown as DaemonRequest)
    expect(runs.get(mine.id)?.status).toBe('completed')
    expect(dispatch.writtenBack.map(run => run.id)).toEqual([blocked.id, mine.id])

    await expect(registry.setVisibility({ kind: 'user', userId: 'u_other' } as Principal, runtimeId, 'public')).rejects.toThrow(/owner/)
    expect((await registry.setVisibility({ kind: 'user', userId: OWNER } as Principal, runtimeId, 'public')).visibility).toBe('public')
    // Re-registration keeps the chosen visibility.
    await registry.handleDaemonRequest(daemon('m1'), register('m1'))
    expect(registry.get(runtimeId)?.visibility).toBe('public')
  })

  it('deregister marks runtimes offline and fails their runs', async () => {
    const { registry, runs } = await host()
    const { runtimes } = await registry.handleDaemonRequest(daemon('m1'), register('m1')) as { runtimes: { id: RuntimeId }[] }
    const run = await runs.enqueue({ agentId: 'a1' as never })
    await registry.handleDaemonRequest(daemon('m1'), { method: 'claim', params: { runtimeIds: [runtimes[0]?.id], slots: 1 } } as unknown as DaemonRequest)
    await registry.handleDaemonRequest(daemon('m1'), { method: 'deregister', params: { machineId: 'm1' } } as unknown as DaemonRequest)
    expect(registry.get(runtimes[0]?.id as RuntimeId)?.availability).toBe('offline')
    expect(runs.get(run.id)?.failureReason).toBe('runtime_offline')
  })
})
