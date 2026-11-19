/* oxlint-disable
   typescript/no-explicit-any, typescript/no-unsafe-member-access, typescript/no-unsafe-assignment,
   typescript/no-unsafe-argument, typescript/no-unsafe-return
   -- recorded platform payloads are untyped JSON */
/**
 * REAL-composition end to end: the Loader boots team-channels and the
 * Telegram provider from a cordis.yml over fake chat/board/workspaces and a
 * fake Bot API. A DM triggers a chat run; the agent's reply is posted back to
 * the same Telegram chat; /issue and /clear go through the board and chat services.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { afterEach, describe, expect, it } from 'vitest'
import TeamChannelsService from '@deepseek-ai/dsh-team-channels'
import { AGENT, MEMBER, WS, owner, provideFakes, waitFor } from '../../team-channels/tests/fakes.ts'
import * as telegramPlugin from '../src/index.ts'
import { TOKEN, fakeTelegram } from './fake-telegram.ts'


let root: string | undefined
let context: Context | undefined
let platform: Awaited<ReturnType<typeof fakeTelegram>> | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  await platform?.close()
  platform = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

describe('Loader composition: team-channels + team-channel-telegram', () => {
  it('DM → run → reply lands in the same conversation', { timeout: 60_000 }, async () => {
    platform = await fakeTelegram()
    root = await mkdtemp(join(tmpdir(), 'dsh-team-channels-loader-'))
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, [
      '- name: fixture-team-services',
      "- name: '@deepseek-ai/dsh-team-channels'",
      "- name: '@deepseek-ai/dsh-team-channel-telegram'",
      '',
    ].join('\n'))
    let fakes: Awaited<ReturnType<typeof provideFakes>> | undefined
    const services = {
      name: 'fixture-team-services',
      async apply(ctx: Context) {
        fakes = await provideFakes(ctx)
      },
    }
    context = new Context()
    context.baseUrl = pathToFileURL(root).href + '/'
    await context.plugin(Loader)
    context.loader.builtins.include = Include
    const modules = new Map<string, unknown>([
      ['fixture-team-services', services],
      ['@deepseek-ai/dsh-team-channels', TeamChannelsService],
      ['@deepseek-ai/dsh-team-channel-telegram', telegramPlugin],
    ])
    context.loader.internal = {
      version: 'v2',
      async import(specifier: string) {
        if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
        return modules.get(specifier)
      },
    } as unknown as NonNullable<typeof context.loader.internal>
    await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
    await context.loader.await()
    expect([...context.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled)).toEqual([])
    await waitFor(() => context!.get('teamChannels') !== undefined)
    const channels = context.get('teamChannels') as unknown as TeamChannelsService
    expect(channels.providerKinds()).toEqual(['telegram'])

    fakes!.chat.respond = text => `Here is the summary for: ${text}`
    const installed = await channels.install(owner, WS, {
      provider: 'telegram', agentId: AGENT, credentialRefs: {}, settings: { apiBaseUrl: platform.httpUrl }, secrets: { botToken: TOKEN },
    })
    // Unlinked first contact: the bot answers in the same DM with a binding code, which the member redeems.
    platform.push({ update_id: 1, message: { message_id: 10, from: { id: 7001, is_bot: false }, chat: { id: 7001, type: 'private' }, date: 1728500000, text: 'hello' } })
    const codeReply = await platform.waitForRequest(`/bot${TOKEN}/sendMessage`)
    expect(codeReply.json().chat_id).toBe('7001')
    const code = /Link code: (\S+)/.exec(codeReply.json().text)![1]!
    await channels.redeemBindingCode({ kind: 'user', userId: MEMBER }, code)

    platform.push({ update_id: 2, message: { message_id: 11, from: { id: 7001, is_bot: false }, chat: { id: 7001, type: 'private' }, date: 1728500010, text: 'summarize incidents' } })
    const reply = await platform.waitForRequest(`/bot${TOKEN}/sendMessage`, 2)
    expect(reply.json()).toEqual({ chat_id: '7001', text: 'Here is the summary for: summarize incidents' })
    const [chat] = fakes!.chat.chats.values()
    expect(chat!.channelBinding).toEqual({ installationId: installed.id, conversationKey: '7001' })
    expect(fakes!.chat.messages(chat!.id).map(m => [m.author.kind, m.text])).toEqual([
      ['member', 'summarize incidents'], ['agent', 'Here is the summary for: summarize incidents'],
    ])

    platform.push({ update_id: 3, message: { message_id: 12, from: { id: 7001, is_bot: false }, chat: { id: 7001, type: 'private' }, date: 1728500020, text: '/issue Investigate disk alerts', entities: [{ type: 'bot_command', offset: 0, length: 6 }] } })
    const created = await platform.waitForRequest(`/bot${TOKEN}/sendMessage`, 3)
    expect(created.json()).toEqual({ chat_id: '7001', text: 'Created DEMO-1: Investigate disk alerts' })
    expect(fakes!.board.issues[0]!.assignee).toEqual({ kind: 'agent', agentId: AGENT })

    platform.push({ update_id: 4, message: { message_id: 13, from: { id: 7001, is_bot: false }, chat: { id: 7001, type: 'private' }, date: 1728500030, text: '/clear' } })
    await platform.waitForRequest(`/bot${TOKEN}/sendMessage`, 4)
    expect(fakes!.chat.cleared).toEqual([chat!.id])
  })
})
