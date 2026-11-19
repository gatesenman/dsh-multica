/* oxlint-disable
   typescript/no-explicit-any, typescript/no-unsafe-member-access, typescript/no-unsafe-assignment,
   typescript/no-unsafe-argument, typescript/no-unsafe-return
   -- recorded platform payloads are untyped JSON */
/** Fake Telegram Bot API for adapter and composition tests. */
import { startFakePlatform, type FakePlatform } from '../../team-channels/tests/fake-servers.ts'

export const BOT = { id: 5550001, username: 'DshTeamBot' }
export const TOKEN = '5550001:AAFakeTokenForTests'

/** Fake Bot API with a queue of pending updates served through getUpdates. */
export async function fakeTelegram(): Promise<FakePlatform & { push(update: unknown): void }> {
  const p = await startFakePlatform()
  const queue: { update_id: number }[] = []
  const api = (method: string) => `/bot${TOKEN}/${method}`
  p.route('POST', api('getMe'), () => ({ body: { ok: true, result: { id: BOT.id, is_bot: true, username: BOT.username } } }))
  p.route('POST', api('deleteWebhook'), () => ({ body: { ok: true, result: true } }))
  p.route('POST', api('setWebhook'), () => ({ body: { ok: true, result: true } }))
  p.route('POST', api('sendMessage'), r => ({ body: { ok: true, result: { message_id: 1, chat: { id: r.json().chat_id } } } }))
  p.route('POST', api('getUpdates'), async (r) => {
    const { offset } = r.json()
    const ready = queue.filter(u => u.update_id >= offset)
    if (ready.length === 0) await new Promise(resolve => setTimeout(resolve, 20))
    return { body: { ok: true, result: ready } }
  })
  return Object.assign(p, { push: (update: { update_id: number }) => { queue.push(update) } })
}
