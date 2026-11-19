import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { DaemonNotification, WorkspaceId } from '@deepseek-ai/dsh-team-contracts'
import { agent, mountHost, OWNER, waitFor, WORKSPACE, type Host } from '../../team-runtime/tests/fakes.ts'
import { DaemonClient, HttpTransport, WebSocketTransport, WorkdirManager, type DaemonTransport } from '../src/index.ts'
import { mountFakeWebServer, quietLogger, ScriptedBackend } from './helpers.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function hostWithGateway(): Promise<{ host: Host; origin: string }> {
  let origin = ''
  const host = await mountHost({}, async (ctx) => { origin = (await mountFakeWebServer(ctx)).origin })
  cleanups.push(() => host.ctx.fiber.dispose())
  host.agents.agents.set('a1', agent('a1'))
  return { host, origin }
}

const register = {
  method: 'register',
  params: {
    machineId: 'm1', machineLabel: 'm1', daemonVersion: 't', workspaceIds: [WORKSPACE], maxConcurrentRuns: 2,
    backends: [{ provider: 'dsh', cliVersion: null, models: [], profileName: null }],
  },
} as const

describe('daemon gateway transports', () => {
  it.each(['websocket', 'http'] as const)('serves register, heartbeat, and pushed notifications over %s', async (kind) => {
    const { host, origin } = await hostWithGateway()
    const options = { serverUrl: origin, token: `daemon:${OWNER}:m1`, reconnectDelayMs: 50 }
    const transport: DaemonTransport = kind === 'websocket' ? new WebSocketTransport(options) : new HttpTransport(options)
    cleanups.push(() => transport.close())
    const result = await transport.request(register as never) as { runtimes: unknown[] }
    expect(result.runtimes).toHaveLength(1)
    const received: DaemonNotification[] = []
    transport.listen('m1' as never, n => received.push(n))
    await transport.request({ method: 'heartbeat', params: { machineId: 'm1', activeRunIds: [] } } as never)
    // The long-poll attaches asynchronously; enqueue until a push lands.
    for (let attempt = 0; attempt < 50 && received.length === 0; attempt++) {
      await host.runs.enqueue({ agentId: 'a1' as never })
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    expect(received[0]?.method).toBe('runs.available')
    await expect(transport.request({ method: 'heartbeat', params: { machineId: 'm2', activeRunIds: [] } } as never))
      .rejects.toMatchObject({ code: 'forbidden' })
  })

  it('rejects requests without a daemon token', async () => {
    const { origin } = await hostWithGateway()
    const response = await fetch(`${origin}/api/team/daemon/heartbeat`, { method: 'POST', body: '{}' })
    expect(response.status).toBe(401)
    const user = await fetch(`${origin}/api/team/daemon/heartbeat`, { method: 'POST', body: '{}', headers: { authorization: `Bearer user:${OWNER}` } })
    expect(user.status).toBe(403)
    const transport = new HttpTransport({ serverUrl: origin, token: 'garbage' })
    cleanups.push(() => transport.close())
    await expect(transport.request(register as never)).rejects.toMatchObject({ code: 'unauthenticated' })
  })

  it('runs a remote daemon end to end over WebSocket', async () => {
    const { host, origin } = await hostWithGateway()
    const root = mkdtempSync(join(tmpdir(), 'wsc-remote-'))
    const backend = new ScriptedBackend('dsh', 'remote')
    const daemon = new DaemonClient({
      transport: new WebSocketTransport({ serverUrl: origin, token: `daemon:${OWNER}:m1` }),
      backends: () => [backend],
      workspaceIds: () => [WORKSPACE as WorkspaceId],
      machineId: 'm1', machineLabel: 'm1', daemonVersion: 't', maxConcurrentRuns: 2, heartbeatIntervalMs: 100,
      workdirs: new WorkdirManager({ root: join(root, 'w'), lockDir: join(root, 'l') }),
      stateFile: join(root, 'state.json'),
      logger: quietLogger,
    })
    cleanups.push(() => daemon.stop())
    await daemon.start()
    const run = await host.runs.enqueue({ agentId: 'a1' as never })
    await waitFor(() => host.runs.get(run.id)?.status === 'completed')
    expect(host.runs.events(run.id)).toHaveLength(1)
  })
})
