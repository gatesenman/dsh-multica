/* oxlint-disable
   typescript/no-explicit-any, typescript/no-unsafe-member-access, typescript/no-unsafe-assignment,
   typescript/no-unsafe-argument, typescript/no-unsafe-return
   -- recorded platform payloads are untyped JSON */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import type { ChannelInboundMessage, ChannelInstallation } from '@deepseek-ai/dsh-team-contracts'
import { ChannelFatalError, createSecretResolver } from '@deepseek-ai/dsh-team-channels'
import { collectFrames, startFakePlatform, staticSecrets, type FakePlatform } from '../../team-channels/tests/fake-servers.ts'
import { AGENT, MEMBER, WS, harness, owner, waitFor, type Harness } from '../../team-channels/tests/fakes.ts'
import { expectRegistrationDisposal } from '../../team-channels/tests/fakes.ts'
import * as plugin from '../src/index.ts'
import { SlackChannelProvider, parseSlackConversationKey, translateSlackEvent } from '../src/index.ts'

const fixture = (name: string): any => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'))
const INSTALLATION = 'chi_slack' as ChannelInstallation['id']

let platform: FakePlatform | undefined
let h: Harness | undefined
const controllers: AbortController[] = []
afterEach(async () => {
  for (const controller of controllers.splice(0)) controller.abort()
  await h?.ctx.fiber.dispose()
  h = undefined
  await platform?.close()
  platform = undefined
})

function installation(apiBaseUrl: string): ChannelInstallation {
  return {
    id: INSTALLATION, workspaceId: WS, provider: 'slack', agentId: AGENT, credentialRefs: {}, settings: { apiBaseUrl }, enabled: true,
    createdBy: MEMBER, createdAt: new Date().toISOString(),
  }
}

async function fakeSlack(): Promise<FakePlatform> {
  const p = await startFakePlatform()
  let tickets = 0
  p.route('POST', '/auth.test', r => (r.headers.authorization === 'Bearer xoxb-test' ? { body: { ok: true, user_id: 'U0BOT' } } : { body: { ok: false, error: 'invalid_auth' } }))
  p.route('POST', '/apps.connections.open', r => (r.headers.authorization === 'Bearer xapp-test'
    ? { body: { ok: true, url: `${p.wsUrl}/link/?ticket=${++tickets}` } }
    : { body: { ok: false, error: 'invalid_auth' } }))
  p.route('POST', '/chat.postMessage', () => ({ body: { ok: true, ts: '1.2' } }))
  return p
}

describe('translateSlackEvent (recorded payloads)', () => {
  it.each([
    ['dm', { conversationKey: 'D0DMCHAN', isDirect: true, mentionedBot: false, text: "what's the status of the deploy?", externalUserId: 'U0HUMAN', externalMessageId: 'D0DMCHAN:1728500000.000100' }],
    ['dm-thread', { conversationKey: 'D0DMCHAN/T:1728500000.000100', isDirect: true, text: 'and the logs?' }],
    ['app-mention', { conversationKey: 'C0GENERAL/T:1728500100.000200', isDirect: false, mentionedBot: true, text: '/issue Login page 500s\nRepro: submit the form' }],
    ['app-mention-in-thread', { conversationKey: 'C0GENERAL/T:1728500100.000200', text: 'follow up' }],
  ])('%s', (name, expected) => {
    expect(translateSlackEvent(INSTALLATION, fixture(name).payload, 'U0BOT')).toMatchObject({ installationId: INSTALLATION, ...expected })
  })

  it.each(['channel-chatter', 'bot-echo', 'message-changed'])('ignores %s', (name) => {
    expect(translateSlackEvent(INSTALLATION, fixture(name).payload, 'U0BOT')).toBeNull()
  })

  it('ignores malformed payloads', () => {
    expect(translateSlackEvent(INSTALLATION, null, 'U0BOT')).toBeNull()
    expect(translateSlackEvent(INSTALLATION, { event: { type: 'message' } }, 'U0BOT')).toBeNull()
  })

  it('round-trips conversation keys', () => {
    expect(parseSlackConversationKey('D1')).toEqual({ channel: 'D1' })
    expect(parseSlackConversationKey('C1/T:1.2')).toEqual({ channel: 'C1', threadTs: '1.2' })
  })
})

describe('Socket Mode transport (fake Slack)', () => {
  it('acks every envelope, delivers addressed events, reconnects on disconnect, and replies in thread', async () => {
    platform = await fakeSlack()
    const provider = new SlackChannelProvider({ secret: staticSecrets({ botToken: 'xoxb-test', appToken: 'xapp-test' }), reconnectDelayMs: 1 })
    const received: ChannelInboundMessage[] = []
    const controller = new AbortController()
    controllers.push(controller)
    const running = provider.start(installation(platform.httpUrl), async (m) => { received.push(m) }, controller.signal)
    const socket = await platform.nextSocket()
    const frames = collectFrames(socket)
    socket.send(JSON.stringify(fixture('hello')))
    for (const name of ['dm', 'channel-chatter', 'app-mention']) socket.send(JSON.stringify(fixture(name)))
    expect(await frames.next(f => f.envelope_id === fixture('dm').envelope_id)).toEqual({ envelope_id: fixture('dm').envelope_id })
    await frames.next(f => f.envelope_id === 'e-chatter')
    await frames.next(f => f.envelope_id === fixture('app-mention').envelope_id)
    await waitFor(() => received.length === 2)
    expect(received.map(m => m.conversationKey)).toEqual(['D0DMCHAN', 'C0GENERAL/T:1728500100.000200'])

    socket.send(JSON.stringify(fixture('disconnect')))
    const second = await platform.nextSocket()
    expect((second as any).requestUrl).toBe('/link/?ticket=2')
    second.send(JSON.stringify(fixture('dm-thread')))
    await waitFor(() => received.length === 3)

    await provider.send(installation(platform.httpUrl), 'C0GENERAL/T:1728500100.000200', 'done', controller.signal)
    const post = await platform.waitForRequest('/chat.postMessage')
    expect(post.headers.authorization).toBe('Bearer xoxb-test')
    expect(post.json()).toEqual({ channel: 'C0GENERAL', text: 'done', thread_ts: '1728500100.000200' })
    await provider.send(installation(platform.httpUrl), 'D0DMCHAN', 'x'.repeat(5000), controller.signal)
    await platform.waitForRequest('/chat.postMessage', 3)
    expect(platform.requests.filter(r => r.path === '/chat.postMessage').slice(1).map(r => r.json())).toEqual([
      { channel: 'D0DMCHAN', text: 'x'.repeat(3900) }, { channel: 'D0DMCHAN', text: 'x'.repeat(1100) },
    ])
    controller.abort()
    await running
  })

  it('fails fatally on invalid tokens', async () => {
    platform = await fakeSlack()
    const provider = new SlackChannelProvider({ secret: staticSecrets({ botToken: 'xoxb-wrong', appToken: 'xapp-test' }) })
    await expect(provider.start(installation(platform.httpUrl), async () => {}, new AbortController().signal))
      .rejects.toBeInstanceOf(ChannelFatalError)
  })
})

describe('end to end with the channel service', () => {
  it('a channel mention runs the agent and the reply lands in the same thread', async () => {
    platform = await fakeSlack()
    h = await harness()
    const provider = new SlackChannelProvider({ secret: createSecretResolver(() => h!.credentials), reconnectDelayMs: 1 })
    h.ctx.effect(() => h!.service.registerProvider(provider))
    h.chat.respond = text => `Deploy is green (re: ${text})`
    const installed = await h.service.install(owner, WS, {
      provider: 'slack', agentId: AGENT, credentialRefs: {}, settings: { apiBaseUrl: platform.httpUrl, appId: 'A0FIXTURE' },
      secrets: { botToken: 'xoxb-test', appToken: 'xapp-test' },
    })
    await h.service.bindUser(owner, installed.id, 'U0HUMAN', MEMBER)
    const socket = await platform.nextSocket()
    socket.send(JSON.stringify(fixture('hello')))
    const mention = fixture('app-mention-in-thread')
    socket.send(JSON.stringify(mention))
    const post = await platform.waitForRequest('/chat.postMessage')
    expect(post.json()).toEqual({ channel: 'C0GENERAL', text: 'Deploy is green (re: follow up)', thread_ts: '1728500100.000200' })
    expect(h.chat.sends).toHaveLength(1)

    // /issue through a mention creates the issue and confirms in the mention's thread.
    socket.send(JSON.stringify(fixture('app-mention')))
    const confirm = await platform.waitForRequest('/chat.postMessage', 2)
    expect(confirm.json()).toEqual({ channel: 'C0GENERAL', text: 'Created DEMO-1: Login page 500s', thread_ts: '1728500100.000200' })
    expect(h.board.issues[0]).toMatchObject({ title: 'Login page 500s', description: 'Repro: submit the form' })
  })
})

describe('plugin registration (HMR safety)', () => {
  it('registers the provider and unregisters it when the plugin fiber is disposed', async () => {
    await expectRegistrationDisposal(plugin, 'slack')
  })
})
