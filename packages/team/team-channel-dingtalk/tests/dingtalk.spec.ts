/* oxlint-disable
   typescript/no-explicit-any, typescript/no-unsafe-member-access, typescript/no-unsafe-assignment,
   typescript/no-unsafe-argument, typescript/no-unsafe-return
   -- recorded platform payloads are untyped JSON */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import type { ChannelInboundMessage, ChannelInstallation } from '@deepseek-ai/dsh-team-contracts'
import { ChannelFatalError } from '@deepseek-ai/dsh-team-channels'
import { collectFrames, startFakePlatform, staticSecrets, type FakePlatform } from '../../team-channels/tests/fake-servers.ts'
import { AGENT, MEMBER, WS, waitFor } from '../../team-channels/tests/fakes.ts'
import { expectRegistrationDisposal } from '../../team-channels/tests/fakes.ts'
import * as plugin from '../src/index.ts'
import { DingTalkChannelProvider, ROBOT_TOPIC, translateDingTalkMessage } from '../src/index.ts'

const fixture = (name: string): any => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'))
const INSTALLATION = 'chi_ding' as ChannelInstallation['id']

let platform: FakePlatform | undefined
const controllers: AbortController[] = []
afterEach(async () => {
  for (const controller of controllers.splice(0)) controller.abort()
  await platform?.close()
  platform = undefined
})

function installation(apiBaseUrl: string): ChannelInstallation {
  return {
    id: INSTALLATION, workspaceId: WS, provider: 'dingtalk', agentId: AGENT, credentialRefs: {},
    settings: { apiBaseUrl, clientId: 'dingappkey', robotCode: 'dingrobot' }, enabled: true, createdBy: MEMBER, createdAt: new Date().toISOString(),
  }
}

async function fakeDingTalk(): Promise<FakePlatform> {
  const p = await startFakePlatform()
  let tickets = 0
  p.route('POST', '/v1.0/gateway/connections/open', r => (r.json().clientSecret === 'sekret'
    ? { body: { endpoint: `${p.wsUrl}/connect`, ticket: `ticket-${++tickets}` } }
    : { status: 401, body: { code: 'InvalidAuthentication' } }))
  p.route('POST', '/v1.0/oauth2/accessToken', r => (r.json().appSecret === 'sekret'
    ? { body: { accessToken: 'at-fixture', expireIn: 7200 } }
    : { status: 400, body: { code: 'invalidClientSecret' } }))
  p.route('POST', '/v1.0/robot/oToMessages/batchSend', () => ({ body: { processQueryKey: 'q1' } }))
  p.route('POST', '/v1.0/robot/groupMessages/send', () => ({ body: { processQueryKey: 'q2' } }))
  return p
}

describe('translateDingTalkMessage (recorded payloads)', () => {
  it('single chat', () => {
    expect(translateDingTalkMessage(INSTALLATION, JSON.parse(fixture('single-text').data))).toMatchObject({
      conversationKey: 'user:staff001', isDirect: true, mentionedBot: false, text: 'rerun the nightly job', externalUserId: 'staff001', externalMessageId: 'msgSingle1',
    })
  })
  it('group @-mention', () => {
    expect(translateDingTalkMessage(INSTALLATION, JSON.parse(fixture('group-at').data))).toMatchObject({
      conversationKey: 'group:cidGroup==', isDirect: false, mentionedBot: true, text: '/issue Upgrade Node',
    })
  })
  it('ignores non-text and malformed data', () => {
    expect(translateDingTalkMessage(INSTALLATION, JSON.parse(fixture('picture').data))).toBeNull()
    expect(translateDingTalkMessage(INSTALLATION, null)).toBeNull()
    expect(translateDingTalkMessage(INSTALLATION, { msgtype: 'text', msgId: 'x', conversationType: '1' })).toBeNull()
  })
})

describe('Stream mode (fake DingTalk gateway)', () => {
  it('subscribes the robot topic, echoes pings, acks callbacks, reconnects on disconnect, and replies by chat kind', async () => {
    platform = await fakeDingTalk()
    const provider = new DingTalkChannelProvider({ secret: staticSecrets({ clientSecret: 'sekret' }), reconnectDelayMs: 1 })
    const received: ChannelInboundMessage[] = []
    const controller = new AbortController()
    controllers.push(controller)
    const inst = installation(platform.httpUrl)
    const running = provider.start(inst, async (m) => { received.push(m) }, controller.signal)
    const socket = await platform.nextSocket()
    expect((socket as any).requestUrl).toBe('/connect?ticket=ticket-1')
    const open = platform.requests.find(r => r.path === '/v1.0/gateway/connections/open')!.json()
    expect(open).toMatchObject({ clientId: 'dingappkey', subscriptions: [{ type: 'CALLBACK', topic: ROBOT_TOPIC }] })
    const frames = collectFrames(socket)
    socket.send(JSON.stringify(fixture('ping')))
    expect(await frames.next()).toEqual({ code: 200, headers: fixture('ping').headers, message: 'OK', data: fixture('ping').data })
    for (const name of ['single-text', 'group-at', 'picture', 'event']) socket.send(JSON.stringify(fixture(name)))
    for (const id of ['msg-single-1', 'msg-group-1', 'msg-pic', 'evt-1']) {
      expect(await frames.next()).toEqual({ code: 200, headers: { contentType: 'application/json', messageId: id }, message: 'OK', data: '{"response":null}' })
    }
    await waitFor(() => received.length === 2)
    expect(received.map(m => m.conversationKey)).toEqual(['user:staff001', 'group:cidGroup=='])

    socket.send(JSON.stringify(fixture('disconnect')))
    const second = await platform.nextSocket()
    expect((second as any).requestUrl).toBe('/connect?ticket=ticket-2')

    await provider.send(inst, 'user:staff001', 'done', controller.signal)
    await provider.send(inst, 'group:cidGroup==', 'created', controller.signal)
    const dm = await platform.waitForRequest('/v1.0/robot/oToMessages/batchSend')
    expect(dm.headers['x-acs-dingtalk-access-token']).toBe('at-fixture')
    expect(dm.json()).toEqual({ robotCode: 'dingrobot', userIds: ['staff001'], msgKey: 'sampleText', msgParam: JSON.stringify({ content: 'done' }) })
    const group = await platform.waitForRequest('/v1.0/robot/groupMessages/send')
    expect(group.json()).toEqual({ robotCode: 'dingrobot', openConversationId: 'cidGroup==', msgKey: 'sampleText', msgParam: JSON.stringify({ content: 'created' }) })
    expect(platform.requests.filter(r => r.path === '/v1.0/oauth2/accessToken')).toHaveLength(1)
    await expect(provider.send(inst, 'bogus', 'x', controller.signal)).rejects.toThrow(/malformed/)
    controller.abort()
    await running
  })

  it('fails fatally on bad credentials', async () => {
    platform = await fakeDingTalk()
    const provider = new DingTalkChannelProvider({ secret: staticSecrets({ clientSecret: 'wrong' }) })
    await expect(provider.start(installation(platform.httpUrl), async () => {}, new AbortController().signal))
      .rejects.toBeInstanceOf(ChannelFatalError)
    await expect(provider.send(installation(platform.httpUrl), 'user:x', 'hi', new AbortController().signal)).rejects.toBeInstanceOf(ChannelFatalError)
  })
})

describe('plugin registration (HMR safety)', () => {
  it('registers the provider and unregisters it when the plugin fiber is disposed', async () => {
    await expectRegistrationDisposal(plugin, 'dingtalk')
  })
})
