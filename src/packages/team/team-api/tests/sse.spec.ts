/** SSE `/api/team/v1/events`: frames reach only members of the event's workspace, evaluated at send time. */
/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-member-access, typescript/no-unsafe-call,
   typescript/no-unsafe-return, typescript/no-unsafe-argument -- JSON response bodies are asserted structurally. */
import { afterEach, describe, expect, it } from 'vitest'
import { startHarness, type Harness, type Json } from './harness.ts'

let h: Harness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

interface Stream {
  readonly frames: { event: string; data: Json }[]
  waitFor(predicate: (frame: { event: string; data: Json }) => boolean): Promise<void>
  close(): void
}

async function open(base: string, token: string, query = ''): Promise<Stream | number> {
  const controller = new AbortController()
  const response = await fetch(`${base}/events${query}`, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal })
  if (response.status !== 200) return response.status
  const frames: { event: string; data: Json }[] = []
  const waiters: (() => void)[] = []
  void (async () => {
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true })
        let end: number
        while ((end = buffer.indexOf('\n\n')) !== -1) {
          const block = buffer.slice(0, end)
          buffer = buffer.slice(end + 2)
          const event = /^event: (.+)$/m.exec(block)?.[1]
          const data = /^data: (.+)$/m.exec(block)?.[1]
          if (event !== undefined && data !== undefined) frames.push({ event, data: JSON.parse(data) })
          for (const w of waiters.splice(0)) w()
        }
      }
    } catch {}
  })()
  return {
    frames,
    async waitFor(predicate) {
      while (!frames.some(predicate)) await new Promise<void>(resolve => waiters.push(resolve))
    },
    close: () => { controller.abort() },
  }
}

async function settle(hub: Harness['hub'], n: number): Promise<void> {
  while (hub.size < n) await new Promise(resolve => setTimeout(resolve, 5))
}

describe('SSE membership filtering', () => {
  it('delivers workspace events to members only, personal events to their user only', async () => {
    h = await startHarness()
    const ada = h.team.addUser('Ada')
    const bob = h.team.addUser('Bob')
    const eve = h.team.addUser('Eve')
    const acme = h.team.addWorkspace(ada.user, 'acme', 'ACME', [{ user: bob.user, role: 'member' }])
    const other = h.team.addWorkspace(eve.user, 'other', 'OTH')
    const sa = await open(h.base, ada.token) as Stream
    const sb = await open(h.base, bob.token) as Stream
    const se = await open(h.base, eve.token) as Stream
    await settle(h.hub, 3)

    const issue = (await h.call(ada.token, 'POST', `/workspaces/${acme.id}/issues`, { title: 'secret plan' })).json
    await h.call(eve.token, 'POST', `/workspaces/${other.id}/issues`, { title: 'eve only' })
    // Bob comments → Ada (auto-subscribed creator) gets an inbox item; Bob does not.
    await h.call(bob.token, 'POST', `/workspaces/${acme.id}/issues/${issue.id}/comments`, { body: 'looks good' })
    await sa.waitFor(f => f.event === 'team/inbox-item')
    await sb.waitFor(f => f.event === 'team/comment-created')
    await se.waitFor(f => f.event === 'team/issue-created')

    const titles = (s: Stream) => s.frames.filter(f => f.event === 'team/issue-created').map(f => f.data.issue.title)
    expect(titles(sa)).toEqual(['secret plan'])
    expect(titles(sb)).toEqual(['secret plan'])
    expect(titles(se)).toEqual(['eve only'])
    expect(sb.frames.some(f => f.event === 'team/inbox-item')).toBe(false)
    expect(se.frames.some(f => JSON.stringify(f.data).includes('secret plan'))).toBe(false)
    expect(sa.frames.find(f => f.event === 'team/activity')?.data.entry.issueId).toBe(issue.id)
    for (const s of [sa, sb, se]) s.close()
  })

  it('stops delivering to a removed member and hides agents the principal may not view', async () => {
    h = await startHarness()
    const ada = h.team.addUser('Ada')
    const bob = h.team.addUser('Bob')
    const acme = h.team.addWorkspace(ada.user, 'acme', 'ACME', [{ user: bob.user, role: 'member' }])
    const sb = await open(h.base, bob.token) as Stream
    await settle(h.hub, 1)
    await h.call(ada.token, 'POST', `/workspaces/${acme.id}/issues`, { title: 'before' })
    await sb.waitFor(f => f.event === 'team/issue-created')
    await h.call(ada.token, 'DELETE', `/workspaces/${acme.id}/members/${bob.user.id}`)
    await h.call(ada.token, 'POST', `/workspaces/${acme.id}/issues`, { title: 'after' })
    await h.call(ada.token, 'POST', `/workspaces/${acme.id}/agents`, { name: 'Hidden', provider: 'dsh' })
    // A frame for Ada's own stream proves the events were published.
    const sa = await open(h.base, ada.token) as Stream
    await settle(h.hub, 2)
    await h.call(ada.token, 'POST', `/workspaces/${acme.id}/issues`, { title: 'marker' })
    await sa.waitFor(f => f.event === 'team/issue-created')
    expect(sb.frames.filter(f => f.event === 'team/issue-created').map(f => f.data.issue.title)).toEqual(['before'])
    expect(sb.frames.some(f => f.event === 'team/agent-changed')).toBe(false)
    sa.close()
    sb.close()
  })

  it('narrows to ?workspaceId= and refuses streams for foreign workspaces or without auth', async () => {
    h = await startHarness()
    const ada = h.team.addUser('Ada')
    const eve = h.team.addUser('Eve')
    const acme = h.team.addWorkspace(ada.user, 'acme', 'ACME')
    const beta = h.team.addWorkspace(ada.user, 'beta', 'BETA')
    expect(await open(h.base, eve.token, `?workspaceId=${acme.id}`)).toBe(403)
    expect((await fetch(`${h.base}/events`)).status).toBe(401)
    const s = await open(h.base, ada.token, `?workspaceId=${beta.id}`) as Stream
    await settle(h.hub, 1)
    await h.call(ada.token, 'POST', `/workspaces/${acme.id}/issues`, { title: 'acme' })
    await h.call(ada.token, 'POST', `/workspaces/${beta.id}/issues`, { title: 'beta' })
    await s.waitFor(f => f.event === 'team/issue-created')
    expect(s.frames.filter(f => f.event === 'team/issue-created').map(f => f.data.issue.title)).toEqual(['beta'])
    s.close()
  })

  it('streams run changes for assignment so the UI can show the run', async () => {
    h = await startHarness()
    const ada = h.team.addUser('Ada')
    const acme = h.team.addWorkspace(ada.user, 'acme', 'ACME')
    const agent = (await h.call(ada.token, 'POST', `/workspaces/${acme.id}/agents`, { name: 'Builder', provider: 'dsh' })).json
    const s = await open(h.base, ada.token) as Stream
    await settle(h.hub, 1)
    await h.call(ada.token, 'POST', `/workspaces/${acme.id}/issues`, { title: 'do it', assignee: { kind: 'agent', agentId: agent.id } })
    await s.waitFor(f => f.event === 'team/run-changed')
    expect(s.frames.find(f => f.event === 'team/run-changed')!.data).toMatchObject({ run: { agentId: agent.id, status: 'queued' }, previous: null })
    s.close()
  })
})
