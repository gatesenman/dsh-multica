/* oxlint-disable
   typescript/no-explicit-any, typescript/no-unsafe-member-access, typescript/no-unsafe-assignment,
   typescript/no-unsafe-argument, typescript/no-unsafe-return
   -- recorded platform payloads are untyped JSON */
import { afterEach, describe, expect, it } from 'vitest'
import { parseChannelCommand } from '@deepseek-ai/dsh-team-contracts'
import {
  ChannelFatalError, ChannelHttpError, backoffDelay, chunkText, createSecretResolver, requestJson, runReconnectingSocket, sleep,
} from '../src/index.ts'
import { startFakePlatform, type FakePlatform } from './fake-servers.ts'

let platform: FakePlatform | undefined
afterEach(async () => {
  await platform?.close()
  platform = undefined
})

describe('parseChannelCommand', () => {
  it.each([
    ['/issue Fix the login page', { kind: 'issue', text: 'Fix the login page' }],
    ['  /issue   multi\nline  ', { kind: 'issue', text: 'multi\nline' }],
    ['/new', { kind: 'new', text: '' }],
    ['/new start over', { kind: 'new', text: 'start over' }],
    ['/clear', { kind: 'clear', text: '' }],
    ['/clearly not a command', { kind: 'message', text: '/clearly not a command' }],
    ['/unknown thing', { kind: 'message', text: '/unknown thing' }],
    ['please /issue later', { kind: 'message', text: 'please /issue later' }],
    ['hello', { kind: 'message', text: 'hello' }],
  ])('%j', (input, expected) => {
    expect(parseChannelCommand(input)).toEqual(expected)
  })
})

describe('chunkText', () => {
  it('keeps short text whole and drops empty text', () => {
    expect(chunkText('hello', 10)).toEqual(['hello'])
    expect(chunkText('  ', 10)).toEqual([])
  })
  it('splits on newlines, then spaces, then hard', () => {
    expect(chunkText('aaaa\nbbbb\ncccc', 10)).toEqual(['aaaa\nbbbb', 'cccc'])
    expect(chunkText('aaaa bbbb cccc', 10)).toEqual(['aaaa bbbb', 'cccc'])
    expect(chunkText('abcdefghijkl', 5)).toEqual(['abcde', 'fghij', 'kl'])
  })
  it('counts code points, never splitting a surrogate pair', () => {
    const chunks = chunkText('😀'.repeat(5), 2)
    expect(chunks).toEqual(['😀😀', '😀😀', '😀'])
    expect(() => chunkText('x', 0)).toThrow(RangeError)
  })
})

describe('helpers', () => {
  it('backoff doubles and caps', () => {
    expect([0, 1, 2, 3, 10].map(n => backoffDelay(n, 100, 1000))).toEqual([0, 100, 200, 400, 1000])
  })
  it('sleep wakes on abort', async () => {
    const controller = new AbortController()
    const pending = sleep(10_000, controller.signal)
    controller.abort()
    expect(await pending).toBe(false)
    expect(await sleep(1, new AbortController().signal)).toBe(true)
  })
  it('requestJson maps auth failures to fatal and others to http errors', async () => {
    platform = await startFakePlatform()
    platform.route('GET', '/ok', () => ({ body: { ok: true } }))
    platform.route('GET', '/auth', () => ({ status: 401, body: {} }))
    platform.route('GET', '/boom', () => ({ status: 500, body: {} }))
    platform.route('GET', '/html', () => ({ body: '<html>' }))
    platform.route('POST', '/echo', r => ({ body: { got: r.json(), type: r.headers['content-type'] } }))
    expect(await requestJson(fetch, `${platform.httpUrl}/ok`)).toEqual({ ok: true })
    await expect(requestJson(fetch, `${platform.httpUrl}/auth`)).rejects.toBeInstanceOf(ChannelFatalError)
    await expect(requestJson(fetch, `${platform.httpUrl}/boom`)).rejects.toBeInstanceOf(ChannelHttpError)
    await expect(requestJson(fetch, `${platform.httpUrl}/html`)).rejects.toThrow(/not JSON/)
    expect(await requestJson(fetch, `${platform.httpUrl}/echo`, { body: { a: 1 } })).toEqual({ got: { a: 1 }, type: 'application/json; charset=utf-8' })
  })
  it('secret resolver reads refs through credentials per call', async () => {
    const values = new Map([['REF_A', 'one']])
    const resolve = createSecretResolver(() => ({
      resolve: async (ref: never) => (values.has(ref) ? { value: values.get(ref)! } : undefined),
    }))
    const installation = { id: 'i', credentialRefs: { token: 'REF_A', missing: 'REF_B' } } as never
    expect(await resolve(installation, 'token')).toBe('one')
    values.set('REF_A', 'two')
    expect(await resolve(installation, 'token')).toBe('two')
    await expect(resolve(installation, 'missing')).rejects.toBeInstanceOf(ChannelFatalError)
    await expect(resolve(installation, 'absent')).rejects.toBeInstanceOf(ChannelFatalError)
  })
})

describe('runReconnectingSocket', () => {
  it('reconnects with a fresh URL after the server drops the connection, and stops on abort', async () => {
    platform = await startFakePlatform()
    const controller = new AbortController()
    const opened: string[] = []
    const received: string[] = []
    let n = 0
    const loop = runReconnectingSocket({
      label: 'test',
      signal: controller.signal,
      reconnectDelayMs: 1,
      open: async () => {
        const url = `${platform!.wsUrl}/?ticket=${++n}`
        opened.push(url)
        return url
      },
      session: () => ({ onMessage: (data) => { received.push(data as string) } }),
    })
    const first = await platform.nextSocket()
    first.send('one')
    await new Promise(resolve => setTimeout(resolve, 20))
    first.close()
    const second = await platform.nextSocket()
    second.send('two')
    await new Promise(resolve => setTimeout(resolve, 20))
    controller.abort()
    await loop
    expect(received).toEqual(['one', 'two'])
    expect(opened.map(u => new URL(u).searchParams.get('ticket'))).toEqual(['1', '2'])
  })

  it('backs off after failed opens and rejects on fatal errors', async () => {
    const controller = new AbortController()
    let calls = 0
    await expect(runReconnectingSocket({
      label: 'test', signal: controller.signal, initialBackoffMs: 1,
      open: async () => {
        if (++calls < 3) throw new Error('temporarily down')
        throw new ChannelFatalError('bad token')
      },
      session: () => ({ onMessage: () => {} }),
    })).rejects.toThrow('bad token')
    expect(calls).toBe(3)
  })

  it('sends heartbeats while open and surfaces fatal frame errors', async () => {
    platform = await startFakePlatform()
    const controller = new AbortController()
    const loop = runReconnectingSocket({
      label: 'test', signal: controller.signal,
      open: async () => platform!.wsUrl,
      session: socket => ({
        heartbeatMs: 10,
        heartbeat: () => { socket.send('ping') },
        onMessage: () => { throw new ChannelFatalError('revoked') },
      }),
    })
    const server = await platform.nextSocket()
    const pings: string[] = []
    server.on('message', (data) => { pings.push((data as Buffer).toString('utf8')) })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(pings.length).toBeGreaterThan(1)
    server.send('anything')
    await expect(loop).rejects.toThrow('revoked')
  })
})
