import { describe, expect, it } from 'vitest'
import { DaemonNotification, DaemonRequest, TeamError } from '@deepseek-ai/dsh-team-contracts'
import {
  DaemonWireError, errorPayload, httpStatusOf, parseHostFrame, parseHttpRequest, parseRequestFrame, parseResult,
} from '../src/wire.ts'

const at = '2026-10-10T00:00:00.000Z'

const requests: DaemonRequest[] = [
  {
    method: 'register',
    params: {
      machineId: 'm1', machineLabel: 'laptop', daemonVersion: '1.0.0', workspaceIds: ['ws_1'], maxConcurrentRuns: 4,
      backends: [{ provider: 'dsh', cliVersion: null, models: ['deepseek/x'], profileName: null }],
    },
  },
  { method: 'heartbeat', params: { machineId: 'm1', activeRunIds: ['run_1'] } },
  { method: 'claim', params: { runtimeIds: ['rt_1'], slots: 2 } },
  { method: 'run.started', params: { runId: 'run_1', workdir: '/tmp/w', backendSessionRef: 's1' } },
  { method: 'run.waiting-directory', params: { runId: 'run_1', path: '/tmp/w' } },
  {
    method: 'run.events',
    params: {
      runId: 'run_1',
      events: [
        { type: 'assistant-text', text: 'hi', at },
        { type: 'tool-call', callId: 'c1', name: 'bash', input: { cmd: 'ls' }, at },
        { type: 'tool-result', callId: 'c1', ok: true, output: 'a\nb', at },
        { type: 'usage', usage: { inputTokens: 1, outputTokens: 2, cachedInputTokens: 0, costUsd: null }, at },
      ],
    },
  },
  { method: 'run.completed', params: { runId: 'run_1', resultSummary: 'done', usage: null, backendSessionRef: null } },
  { method: 'run.failed', params: { runId: 'run_1', reason: 'agent_error.provider_network', message: 'boom', backendSessionRef: null } },
  { method: 'deregister', params: { machineId: 'm1' } },
].map(request => DaemonRequest.parse(request))

describe('daemon wire protocol', () => {
  it.each(requests.map(request => [request.method, request] as const))('round-trips %s through a JSON frame', (_method, request) => {
    const frame = JSON.parse(JSON.stringify({ id: 7, method: request.method, params: request.params }))
    const parsed = parseRequestFrame(frame)
    expect(parsed.id).toBe(7)
    expect(parsed.request).toEqual(request)
    expect(parseHttpRequest(request.method, JSON.parse(JSON.stringify(request.params)))).toEqual(request)
  })

  it('round-trips host notifications and responses', () => {
    const notifications: DaemonNotification[] = [
      { method: 'runs.available', params: { runtimeIds: ['rt_1'] } },
      { method: 'run.cancel', params: { runId: 'run_1' } },
      { method: 'run.steer', params: { runId: 'run_1', text: 'also add tests' } },
    ].map(notification => DaemonNotification.parse(notification))
    for (const notification of notifications) {
      expect(parseHostFrame(JSON.parse(JSON.stringify(notification)))).toEqual({ kind: 'notification', notification })
    }
    expect(parseHostFrame({ id: 'a', result: { ok: true } })).toEqual({ kind: 'response', frame: { id: 'a', result: { ok: true } } })
    expect(parseHostFrame({ id: 1, error: { code: 'forbidden', message: 'no' } }).kind).toBe('response')
    expect(parseResult('heartbeat', { ok: true })).toEqual({ ok: true })
    expect(parseResult('claim', { assignments: [] })).toEqual({ assignments: [] })
    expect(() => parseResult('register', { nope: 1 })).toThrow()
  })

  it('rejects malformed frames as invalid and maps error codes', () => {
    expect(() => parseRequestFrame({ id: 1, method: 'claim', params: { runtimeIds: [], slots: 0 } })).toThrow(TeamError)
    expect(() => parseRequestFrame({ method: 'heartbeat' })).toThrow(/malformed/)
    expect(() => parseHttpRequest('explode', {})).toThrow(/invalid daemon request/)
    expect(errorPayload(new TeamError('forbidden', 'x'))).toEqual({ code: 'forbidden', message: 'x' })
    expect(errorPayload(new DaemonWireError('unavailable', 'y'))).toEqual({ code: 'unavailable', message: 'y' })
    expect(errorPayload(new Error('z'))).toEqual({ code: 'internal', message: 'z' })
    expect([httpStatusOf('unauthenticated'), httpStatusOf('invalid'), httpStatusOf('internal')]).toEqual([401, 400, 500])
  })
})
