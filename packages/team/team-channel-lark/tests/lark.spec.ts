/* oxlint-disable
   typescript/no-explicit-any, typescript/no-unsafe-member-access, typescript/no-unsafe-assignment,
   typescript/no-unsafe-argument, typescript/no-unsafe-return
   -- recorded platform payloads are untyped JSON */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import type { WebSocket } from 'ws'
import type { ChannelInboundMessage, ChannelInstallation } from '@deepseek-ai/dsh-team-contracts'
import { ChannelFatalError } from '@deepseek-ai/dsh-team-channels'
import { startFakePlatform, staticSecrets, type FakePlatform } from '../../team-channels/tests/fake-servers.ts'
import { AGENT, MEMBER, WS, waitFor } from '../../team-channels/tests/fakes.ts'
import { expectRegistrationDisposal } from '../../team-channels/tests/fakes.ts'
import * as plugin from '../src/index.ts'
import {
  FrameMethod, LarkChannelProvider, decodeFrame, encodeFrame, larkOrigin, parseLarkConversationKey, translateLarkEvent,
} from '../src/index.ts'

const fixture = (name: string): any => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'))
const INSTALLATION = 'chi_lark' as ChannelInstallation['id']

let platform: FakePlatform | undefined
const controllers: AbortController[] = []
afterEach(async () => {
  for (const controller of controllers.splice(0)) controller.abort()
  await platform?.close()
  platform = undefined
})

function installation(settings: Record<string, string>): ChannelInstallation {
  return {
    id: INSTALLATION, workspaceId: WS, provider: 'lark', agentId: AGENT, credentialRefs: {}, settings: { appId: 'cli_fixture', ...settings },
    enabled: true, createdBy: MEMBER, createdAt: new Date().toISOString(),
  }
}

describe('frame codec', () => {
  it('matches the protobuf wire bytes of a known frame', () => {
    const bytes = Uint8Array.from([
      0x08, 0x01, 0x10, 0x02, 0x18, 0x03, 0x20, 0x01,
      0x2a, 0x0d, 0x0a, 0x04, ...Buffer.from('type'), 0x12, 0x05, ...Buffer.from('event'),
      0x42, 0x02, ...Buffer.from('{}'),
    ])
    const frame = decodeFrame(bytes)
    expect(frame).toMatchObject({ seqId: 1n, logId: 2n, service: 3, method: 1, headers: { type: 'event' } })
    expect(Buffer.from(frame.payload!).toString()).toBe('{}')
    expect(encodeFrame(frame)).toEqual(bytes)
  })

  it('round-trips large ids and skips unknown fields', () => {
    const frame = { seqId: 2n ** 63n + 5n, logId: 7n, service: 1234, method: 0, headers: { type: 'ping', a: 'ü' }, logIdNew: 'x' }
    const bytes = encodeFrame(frame)
    const withUnknown = Uint8Array.from([...bytes, 0x58, 0x05, 0x62, 0x01, 0x41])
    expect(decodeFrame(withUnknown)).toMatchObject(frame)
    expect(() => decodeFrame(Uint8Array.from([0x08, 0x80]))).toThrow(RangeError)
  })
})

describe('translateLarkEvent (recorded payloads)', () => {
  it.each([
    ['p2p-text', { conversationKey: 'oc_p2p', isDirect: true, mentionedBot: false, text: 'draft the release notes', externalUserId: 'ou_human', externalMessageId: 'om_p2p_1' }],
    ['group-mention', { conversationKey: 'oc_group/root:om_group_1', isDirect: false, mentionedBot: true, text: 'ask @Alice about /issue' }],
    ['group-thread-mention', { conversationKey: 'oc_group/root:om_group_1', mentionedBot: true, text: '/clear' }],
    ['group-no-mention', { conversationKey: 'oc_group/root:om_group_3', isDirect: false, mentionedBot: false, text: '@Alice lunch?' }],
  ])('%s', (name, expected) => {
    expect(translateLarkEvent(INSTALLATION, fixture(name), 'ou_bot')).toMatchObject(expected)
  })

  it.each(['image', 'app-sender', 'reaction'])('ignores %s', (name) => {
    expect(translateLarkEvent(INSTALLATION, fixture(name), 'ou_bot')).toBeNull()
  })

  it('keys and origins', () => {
    expect(parseLarkConversationKey('oc_1')).toEqual({ chatId: 'oc_1' })
    expect(parseLarkConversationKey('oc_1/root:om_2')).toEqual({ chatId: 'oc_1', rootId: 'om_2' })
    expect(larkOrigin(installation({}))).toBe('https://open.feishu.cn')
    expect(larkOrigin(installation({ domain: 'lark' }))).toBe('https://open.larksuite.com')
  })
})

async function fakeLark(): Promise<FakePlatform> {
  const p = await startFakePlatform()
  p.route('POST', '/open-apis/auth/v3/tenant_access_token/internal', r => (r.json().app_secret === 'sekret'
    ? { body: { code: 0, msg: 'ok', tenant_access_token: 't-fixture', expire: 7200 } }
    : { body: { code: 10014, msg: 'app secret invalid' } }))
  p.route('GET', '/open-apis/bot/v3/info', () => ({ body: { code: 0, msg: 'ok', bot: { app_name: 'DSH Bot', open_id: 'ou_bot', activate_status: 2 } } }))
  let n = 0
  p.route('POST', '/callback/ws/endpoint', () => ({
    body: { code: 0, msg: 'ok', data: { URL: `${p.wsUrl}/ws/v2?fpid=1&aid=2&device_id=${++n}&service_id=777`, ClientConfig: { PingInterval: 1, ReconnectCount: -1 } } },
  }))
  p.route('POST', '/open-apis/im/v1/messages', () => ({ body: { code: 0, msg: 'ok', data: { message_id: 'om_out' } } }))
  p.route('POST', '/open-apis/im/v1/messages/om_group_1/reply', () => ({ body: { code: 0, msg: 'ok', data: { message_id: 'om_out2' } } }))
  return p
}

function eventFrame(seq: bigint, envelope: unknown, extra: Record<string, string> = {}): Uint8Array {
  return encodeFrame({
    seqId: seq, logId: seq, service: 777, method: FrameMethod.data,
    headers: { type: 'event', message_id: `msg-${seq}`, sum: '1', seq: '0', trace_id: 't', ...extra },
    payloadEncoding: '', payloadType: '', payload: new TextEncoder().encode(JSON.stringify(envelope)),
  })
}

function binaryFrames(socket: WebSocket) {
  const frames: ReturnType<typeof decodeFrame>[] = []
  socket.on('message', (data: Buffer) => frames.push(decodeFrame(new Uint8Array(data))))
  return frames
}

describe('long connection (fake Lark open platform)', () => {
  it('acks data frames, pings, reassembles multi-part payloads, and replies in thread', { timeout: 20_000 }, async () => {
    platform = await fakeLark()
    const provider = new LarkChannelProvider({ secret: staticSecrets({ appSecret: 'sekret' }), reconnectDelayMs: 1 })
    const received: ChannelInboundMessage[] = []
    const controller = new AbortController()
    controllers.push(controller)
    const inst = installation({ apiBaseUrl: platform.httpUrl })
    const running = provider.start(inst, async (m) => { received.push(m) }, controller.signal)
    const socket = await platform.nextSocket()
    expect((socket as any).requestUrl).toContain('service_id=777')
    const frames = binaryFrames(socket)
    socket.send(eventFrame(1n, fixture('p2p-text')))
    socket.send(eventFrame(2n, fixture('group-no-mention')))
    // A two-part payload delivered out of order.
    const whole = new TextEncoder().encode(JSON.stringify(fixture('group-mention')))
    const half = Math.floor(whole.length / 2)
    const part = (seq: number, payload: Uint8Array) => encodeFrame({
      seqId: 3n, logId: 3n, service: 777, method: FrameMethod.data, headers: { type: 'event', message_id: 'multi', sum: '2', seq: String(seq) }, payload,
    })
    socket.send(part(1, whole.subarray(half)))
    socket.send(part(0, whole.subarray(0, half)))
    await waitFor(() => received.length === 2)
    expect(received.map(m => m.externalMessageId)).toEqual(['om_p2p_1', 'om_group_1'])
    await waitFor(() => frames.filter(f => f.method === FrameMethod.data).length === 3)
    const acks = frames.filter(f => f.method === FrameMethod.data)
    expect(acks.map(f => f.headers.message_id)).toEqual(['msg-1', 'msg-2', 'multi'])
    expect(JSON.parse(Buffer.from(acks[0]!.payload!).toString())).toEqual({ code: 200 })
    await waitFor(() => frames.some(f => f.method === FrameMethod.control && f.headers.type === 'ping'), 3000)
    expect(frames.find(f => f.headers.type === 'ping')!.service).toBe(777)

    await provider.send(inst, 'oc_group/root:om_group_1', 'on it', controller.signal)
    const reply = await platform.waitForRequest('/open-apis/im/v1/messages/om_group_1/reply')
    expect(reply.headers.authorization).toBe('Bearer t-fixture')
    expect(reply.json()).toEqual({ msg_type: 'text', content: JSON.stringify({ text: 'on it' }), reply_in_thread: true })
    await provider.send(inst, 'oc_p2p', 'hello', controller.signal)
    const dm = await platform.waitForRequest('/open-apis/im/v1/messages')
    expect(dm.query.get('receive_id_type')).toBe('chat_id')
    expect(dm.json()).toEqual({ receive_id: 'oc_p2p', msg_type: 'text', content: JSON.stringify({ text: 'hello' }) })
    // The tenant token is cached across calls.
    expect(platform.requests.filter(r => r.path.endsWith('tenant_access_token/internal'))).toHaveLength(1)

    socket.close()
    await platform.nextSocket()
    expect(platform.requests.filter(r => r.path === '/callback/ws/endpoint')).toHaveLength(2)
    controller.abort()
    await running
  })

  it('fails fatally with an invalid app secret', async () => {
    platform = await fakeLark()
    const provider = new LarkChannelProvider({ secret: staticSecrets({ appSecret: 'wrong' }) })
    await expect(provider.start(installation({ apiBaseUrl: platform.httpUrl }), async () => {}, new AbortController().signal))
      .rejects.toBeInstanceOf(ChannelFatalError)
  })
})

describe('plugin registration (HMR safety)', () => {
  it('registers the provider and unregisters it when the plugin fiber is disposed', async () => {
    await expectRegistrationDisposal(plugin, 'lark')
  })
})
