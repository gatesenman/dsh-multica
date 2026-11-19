/* oxlint-disable
   typescript/no-explicit-any, typescript/no-unsafe-member-access, typescript/no-unsafe-assignment,
   typescript/no-unsafe-argument, typescript/no-unsafe-return
   -- recorded platform payloads are untyped JSON */
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { ChannelInboundMessage, ChannelInstallation } from '@deepseek-ai/dsh-team-contracts'
import TeamChannelsService, { ChannelFatalError, createSecretResolver } from '@deepseek-ai/dsh-team-channels'
import { staticSecrets } from '../../team-channels/tests/fake-servers.ts'
import { BOT, TOKEN, fakeTelegram } from './fake-telegram.ts'
import { AGENT, MEMBER, WS, owner, provideFakes, waitFor } from '../../team-channels/tests/fakes.ts'
import { expectRegistrationDisposal } from '../../team-channels/tests/fakes.ts'
import * as plugin from '../src/index.ts'
import { TelegramChannelProvider, parseTelegramConversationKey, translateTelegramUpdate } from '../src/index.ts'

const fixture = (name: string): any => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'))
const INSTALLATION = 'chi_tg' as ChannelInstallation['id']

let platform: Awaited<ReturnType<typeof fakeTelegram>> | undefined
let server: Server | undefined
let ctx: Context | undefined
const controllers: AbortController[] = []
afterEach(async () => {
  for (const controller of controllers.splice(0)) controller.abort()
  await ctx?.fiber.dispose()
  ctx = undefined
  if (server !== undefined) await new Promise(resolve => server!.close(resolve))
  server = undefined
  await platform?.close()
  platform = undefined
})

function installation(apiBaseUrl: string, settings: Record<string, string> = {}): ChannelInstallation {
  return {
    id: INSTALLATION, workspaceId: WS, provider: 'telegram', agentId: AGENT, credentialRefs: {}, settings: { apiBaseUrl, ...settings },
    enabled: true, createdBy: MEMBER, createdAt: new Date().toISOString(),
  }
}

describe('translateTelegramUpdate (recorded payloads)', () => {
  it.each([
    ['private-text', { conversationKey: '7001', isDirect: true, mentionedBot: false, text: "summarize yesterday's incidents", externalUserId: '7001', externalMessageId: '7001:41' }],
    ['private-command', { conversationKey: '7001', isDirect: true, text: '/issue Flaky CI on main' }],
    ['group-mention', { conversationKey: '-1001234567890', isDirect: false, mentionedBot: true, text: 'can you check the build?' }],
    ['group-command-addressed', { isDirect: false, mentionedBot: true, text: '/clear' }],
    ['group-chatter', { isDirect: false, mentionedBot: false, text: 'anyone for coffee? @someone_else' }],
    ['group-reply-to-bot', { mentionedBot: true, text: 'thanks, and the tests?' }],
    ['topic-mention', { conversationKey: '-1009876543210/topic:118', mentionedBot: true, text: '🚀 deploy status?' }],
    ['photo-caption', { isDirect: true, text: 'what is wrong in this screenshot?' }],
  ])('%s', (name, expected) => {
    expect(translateTelegramUpdate(INSTALLATION, fixture(name), BOT)).toMatchObject(expected)
  })

  it.each(['sticker', 'from-bot'])('ignores %s', (name) => {
    expect(translateTelegramUpdate(INSTALLATION, fixture(name), BOT)).toBeNull()
  })

  it('parses conversation keys', () => {
    expect(parseTelegramConversationKey('42')).toEqual({ chatId: '42' })
    expect(parseTelegramConversationKey('-100/topic:7')).toEqual({ chatId: '-100', threadId: 7 })
  })
})

describe('long polling (fake Bot API)', () => {
  it('clears any webhook, advances the offset, and delivers each update once', async () => {
    platform = await fakeTelegram()
    const provider = new TelegramChannelProvider({ secret: staticSecrets({ botToken: TOKEN }), pollTimeoutSeconds: 1 })
    const received: ChannelInboundMessage[] = []
    const controller = new AbortController()
    controllers.push(controller)
    const running = provider.start(installation(platform.httpUrl), async (m) => { received.push(m) }, controller.signal)
    await platform.waitForRequest(`/bot${TOKEN}/deleteWebhook`)
    platform.push(fixture('private-text'))
    platform.push(fixture('group-chatter'))
    await waitFor(() => received.length === 1)
    platform.push(fixture('topic-mention'))
    await waitFor(() => received.length === 2)
    await new Promise(resolve => setTimeout(resolve, 60))
    // Group chatter without a mention never leaves the provider.
    expect(received.map(m => m.externalMessageId)).toEqual(['7001:41', '-1009876543210:120'])
    const polls = platform.requests.filter(r => r.path.endsWith('/getUpdates')).map(r => r.json())
    expect(polls[0]).toEqual({ offset: 0, timeout: 1, allowed_updates: ['message'] })
    expect(polls.at(-1)!.offset).toBe(815000008)
    controller.abort()
    await running
  })

  it('sends replies into the forum topic, chunked at 4096 characters', async () => {
    platform = await fakeTelegram()
    const provider = new TelegramChannelProvider({ secret: staticSecrets({ botToken: TOKEN }) })
    await provider.send(installation(platform.httpUrl), '-1009876543210/topic:118', 'y'.repeat(5000), new AbortController().signal)
    expect(platform.requests.map(r => r.json())).toEqual([
      { chat_id: '-1009876543210', text: 'y'.repeat(4096), message_thread_id: 118 },
      { chat_id: '-1009876543210', text: 'y'.repeat(904), message_thread_id: 118 },
    ])
  })

  it('fails fatally on an unauthorized token and retries transient errors', async () => {
    platform = await fakeTelegram()
    platform.route('POST', '/botbad/getMe', () => ({ status: 401, body: { ok: false, error_code: 401, description: 'Unauthorized' } }))
    const bad = new TelegramChannelProvider({ secret: staticSecrets({ botToken: 'bad' }) })
    await expect(bad.start(installation(platform.httpUrl), async () => {}, new AbortController().signal))
      .rejects.toBeInstanceOf(ChannelFatalError)

    let calls = 0
    platform.route('POST', `/bot${TOKEN}/getUpdates`, () => (++calls < 3 ? { status: 502, body: {} } : { body: { ok: true, result: [fixture('private-text')] } }))
    const received: ChannelInboundMessage[] = []
    const controller = new AbortController()
    controllers.push(controller)
    const provider = new TelegramChannelProvider({ secret: staticSecrets({ botToken: TOKEN }), initialBackoffMs: 1 })
    const running = provider.start(installation(platform.httpUrl), async (m) => { received.push(m) }, controller.signal)
    await waitFor(() => received.length >= 1)
    controller.abort()
    await running
  })
})

describe('webhook mode through /api/team/hooks/channel/<id>', () => {
  it('registers the webhook and accepts only deliveries carrying the secret token', async () => {
    platform = await fakeTelegram()
    ctx = new Context()
    const fakes = await provideFakes(ctx)
    let route: { path: string; handler: (req: any, res: any) => unknown } | undefined
    ctx.provide('webServer', { register: (r: typeof route) => { route = r; return () => { route = undefined } } } as never)
    await ctx.plugin(TeamChannelsService, {} as never)
    await waitFor(() => ctx!.get('teamChannels') !== undefined && route !== undefined)
    const service = ctx.get('teamChannels') as unknown as TeamChannelsService
    server = createServer((req, res) => {
      if (route !== undefined && req.url!.startsWith(route.path)) void route.handler(req, res)
      else res.writeHead(404).end()
    })
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    service.registerProvider(new TelegramChannelProvider({ secret: createSecretResolver(() => fakes.credentials) }))
    fakes.chat.respond = text => `ack ${text}`
    const installed = await service.install(owner, WS, {
      provider: 'telegram', agentId: AGENT, credentialRefs: {},
      settings: { apiBaseUrl: platform.httpUrl, mode: 'webhook', webhookUrl: 'https://team.example/api/team/hooks/channel/x' },
      secrets: { botToken: TOKEN, webhookSecret: 'hook-secret-123' },
    })
    await service.bindUser(owner, installed.id, '7001', MEMBER)
    const setWebhook = await platform.waitForRequest(`/bot${TOKEN}/setWebhook`)
    expect(setWebhook.json()).toEqual({ url: 'https://team.example/api/team/hooks/channel/x', secret_token: 'hook-secret-123', allowed_updates: ['message'] })

    const hook = `${origin}/api/team/hooks/channel/${installed.id}`
    const post = (headers: Record<string, string>, body: string) => fetch(hook, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body })
    expect((await post({ 'x-telegram-bot-api-secret-token': 'wrong' }, JSON.stringify(fixture('private-text')))).status).toBe(401)
    expect((await post({}, JSON.stringify(fixture('private-text')))).status).toBe(401)
    expect((await post({ 'x-telegram-bot-api-secret-token': 'hook-secret-123' }, '{nope')).status).toBe(400)
    expect((await fetch(hook)).status).toBe(405)
    expect((await fetch(`${origin}/api/team/hooks/channel/chi_missing`, { method: 'POST', body: '{}' })).status).toBe(404)
    const ok = await post({ 'x-telegram-bot-api-secret-token': 'hook-secret-123' }, JSON.stringify(fixture('private-text')))
    expect(ok.status).toBe(200)
    const reply = await platform.waitForRequest(`/bot${TOKEN}/sendMessage`)
    expect(reply.json()).toEqual({ chat_id: '7001', text: "ack summarize yesterday's incidents" })
  })
})

describe('plugin registration (HMR safety)', () => {
  it('registers the provider and unregisters it when the plugin fiber is disposed', async () => {
    await expectRegistrationDisposal(plugin, 'telegram')
  })
})
