/* oxlint-disable
   typescript/no-explicit-any, typescript/no-unsafe-member-access, typescript/no-unsafe-assignment,
   typescript/no-unsafe-argument, typescript/no-unsafe-return
   -- recorded platform payloads are untyped JSON */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import type { ChannelInboundMessage, ChannelInstallation } from '@deepseek-ai/dsh-team-contracts'
import { ChannelFatalError, ChannelHttpError } from '@deepseek-ai/dsh-team-channels'
import { collectFrames, startFakePlatform, staticSecrets, type FakePlatform } from '../../team-channels/tests/fake-servers.ts'
import { AGENT, MEMBER, WS, waitFor } from '../../team-channels/tests/fakes.ts'
import { expectRegistrationDisposal } from '../../team-channels/tests/fakes.ts'
import * as plugin from '../src/index.ts'
import { WeComChannelProvider, translateWeComMessage } from '../src/index.ts'

const fixture = (name: string): any => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'))
const INSTALLATION = 'chi_wecom' as ChannelInstallation['id']

let platform: FakePlatform | undefined
const controllers: AbortController[] = []
afterEach(async () => {
  for (const controller of controllers.splice(0)) controller.abort()
  await platform?.close()
  platform = undefined
})

function installation(wsUrl: string, settings: Record<string, string> = {}): ChannelInstallation {
  return {
    id: INSTALLATION, workspaceId: WS, provider: 'wecom', agentId: AGENT, credentialRefs: {}, settings: { wsUrl, botId: 'aibfixture', ...settings },
    enabled: true, createdBy: MEMBER, createdAt: new Date().toISOString(),
  }
}

describe('translateWeComMessage (recorded payloads)', () => {
  it('single chat', () => {
    expect(translateWeComMessage(INSTALLATION, fixture('single-text').body)).toMatchObject({
      conversationKey: 'single:zhangsan', isDirect: true, mentionedBot: false, text: "check yesterday's alerts", externalUserId: 'zhangsan',
    })
  })
  it('group @-mention strips the leading mention (or the configured bot name)', () => {
    expect(translateWeComMessage(INSTALLATION, fixture('group-at').body)).toMatchObject({
      conversationKey: 'group:wrkSFfCgAAfixture', isDirect: false, mentionedBot: true, text: '/issue 修复登录',
    })
    expect(translateWeComMessage(INSTALLATION, fixture('group-at').body, 'DSH助手')!.text).toBe('/issue 修复登录')
  })
  it('ignores non-text bodies', () => {
    expect(translateWeComMessage(INSTALLATION, fixture('image').body)).toBeNull()
    expect(translateWeComMessage(INSTALLATION, null)).toBeNull()
  })
})

describe('smart-bot long connection (fake WeCom server)', () => {
  it('subscribes, heartbeats, delivers messages, reconnects on disconnected_event, and sends acked markdown', async () => {
    platform = await startFakePlatform()
    const provider = new WeComChannelProvider({ secret: staticSecrets({ secret: 'sekret' }), heartbeatMs: 20, reconnectDelayMs: 1, ackTimeoutMs: 2000 })
    const received: ChannelInboundMessage[] = []
    const controller = new AbortController()
    controllers.push(controller)
    const inst = installation(`${platform.wsUrl}/`)
    const running = provider.start(inst, async (m) => { received.push(m) }, controller.signal)
    const socket = await platform.nextSocket()
    const frames = collectFrames(socket)
    const subscribe = await frames.next(f => f.cmd === 'aibot_subscribe')
    expect(subscribe.body).toEqual({ bot_id: 'aibfixture', secret: 'sekret' })
    // Sends before the subscription is acknowledged fail fast.
    await expect(provider.send(inst, 'single:zhangsan', 'early', controller.signal)).rejects.toBeInstanceOf(ChannelHttpError)
    socket.send(JSON.stringify({ headers: { req_id: subscribe.headers.req_id }, errcode: 0, errmsg: 'ok' }))
    await frames.next(f => f.cmd === 'ping')
    for (const name of ['single-text', 'image', 'enter-chat', 'group-at']) socket.send(JSON.stringify(fixture(name)))
    await waitFor(() => received.length === 2)
    expect(received.map(m => m.conversationKey)).toEqual(['single:zhangsan', 'group:wrkSFfCgAAfixture'])

    const sending = provider.send(inst, 'group:wrkSFfCgAAfixture', '**done**', controller.signal)
    const out = await frames.next(f => f.cmd === 'aibot_send_msg')
    expect(out.body).toEqual({ chatid: 'wrkSFfCgAAfixture', msgtype: 'markdown', markdown: { content: '**done**' } })
    socket.send(JSON.stringify({ headers: { req_id: out.headers.req_id }, errcode: 0, errmsg: 'ok' }))
    await sending
    const failing = provider.send(inst, 'single:zhangsan', 'nope', controller.signal)
    const out2 = await frames.next(f => f.cmd === 'aibot_send_msg')
    socket.send(JSON.stringify({ headers: { req_id: out2.headers.req_id }, errcode: 93006, errmsg: 'invalid chatid' }))
    await expect(failing).rejects.toThrow(/93006/)
    await expect(provider.send(inst, 'weird', 'x', controller.signal)).rejects.toThrow(/malformed/)

    socket.send(JSON.stringify(fixture('disconnected')))
    const second = await platform.nextSocket()
    const frames2 = collectFrames(second)
    await frames2.next(f => f.cmd === 'aibot_subscribe')
    controller.abort()
    await running
  })

  it('a rejected subscription is fatal', async () => {
    platform = await startFakePlatform()
    const provider = new WeComChannelProvider({ secret: staticSecrets({ secret: 'wrong' }) })
    const running = provider.start(installation(`${platform.wsUrl}/`), async () => {}, new AbortController().signal)
    const socket = await platform.nextSocket()
    const frames = collectFrames(socket)
    const subscribe = await frames.next(f => f.cmd === 'aibot_subscribe')
    socket.send(JSON.stringify({ headers: { req_id: subscribe.headers.req_id }, errcode: 40058, errmsg: 'invalid secret' }))
    await expect(running).rejects.toBeInstanceOf(ChannelFatalError)
  })
})

describe('plugin registration (HMR safety)', () => {
  it('registers the provider and unregisters it when the plugin fiber is disposed', async () => {
    await expectRegistrationDisposal(plugin, 'wecom')
  })
})
