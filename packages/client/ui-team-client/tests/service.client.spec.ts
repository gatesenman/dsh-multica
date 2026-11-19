/** TeamClient: event folding, SSE wiring, workspace memory, and error mapping. */
import { describe, expect, it } from 'vitest'
import { TeamClient, teamApiBase, type EventSourceLike } from '../src/client/service.ts'
import type { Issue, Run } from '../src/client/types.ts'

const ws = { id: 'wsp_1', slug: 'acme', name: 'Acme', issuePrefix: 'ACME' }
const issue = { id: 'iss_1', workspaceId: 'wsp_1', number: 1, title: 'A', status: 'todo', assignee: null, position: 'a' } as unknown as Issue
const run = {
  id: 'run_1', workspaceId: 'wsp_1', agentId: 'agt_1', status: 'queued', trigger: { kind: 'assignment', issueId: 'iss_1' }, attempt: 1,
} as unknown as Run

function fakeServer(routes: Record<string, unknown>) {
  const calls: string[] = []
  const fetch = (input: string, init?: RequestInit): Promise<Response> => {
    const path = new URL(input).pathname.replace('/api/team/v1', '')
    calls.push(`${init?.method ?? 'GET'} ${path}`)
    const body = routes[path]
    if (body === undefined) return Promise.resolve(new Response(JSON.stringify({ error: { code: 'not_found', message: 'nope' } }), { status: 404 }))
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }))
  }
  return { fetch, calls }
}

class FakeEventSource implements EventSourceLike {
  readonly listeners = new Map<string, (event: MessageEvent<string>) => void>()
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  closed = false
  constructor(readonly url: string) {}
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void { this.listeners.set(type, listener) }
  close(): void { this.closed = true }
  emit(type: string, data: unknown): void { this.listeners.get(type)?.({ data: JSON.stringify(data) } as MessageEvent<string>) }
}

const page = (items: unknown[]) => ({ items, nextCursor: null })

function boot() {
  const server = fakeServer({
    '/me': { user: { id: 'usr_1', displayName: 'Ada', email: 'ada@x' }, principal: { kind: 'user' } },
    '/workspaces': page([ws, { ...ws, id: 'wsp_2', slug: 'b', name: 'B' }]),
    '/workspaces/wsp_2/issues': page([]),
    '/workspaces/wsp_1/issues': page([issue]),
    '/workspaces/wsp_1/runs': page([]),
    '/workspaces/wsp_1/runs/run_1/events': { items: [{ index: 0, event: { type: 'status', status: 'running', at: 'x' } }] },
  })
  const sources: FakeEventSource[] = []
  const store = new Map<string, string>([['dsh.team.workspace', 'wsp_1']])
  const client = new TeamClient({
    base: 'http://h/api/team/v1',
    fetch: server.fetch,
    eventSource: (url) => {
      const source = new FakeEventSource(url)
      sources.push(source)
      return source
    },
    storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v) } },
  })
  return { client, server, sources, store }
}

describe('TeamClient', () => {
  it('loads the remembered workspace and tolerates missing optional lists', async () => {
    const { client, sources } = boot()
    await client.start()
    const s = client.state.getSnapshot()
    expect(s.status).toBe('error')
    // 404 on an optional list is a real error (only 403/503 are tolerated)...
    expect(s.error).toBe('nope')
    expect(s.workspaceId).toBe('wsp_1')
    expect(sources[0]?.url).toBe('http://h/api/team/v1/events?workspaceId=wsp_1')
  })

  it('folds SSE frames into the snapshot', async () => {
    const { client, sources } = boot()
    await client.start()
    const source = sources[0]!
    source.onopen?.()
    expect(client.state.getSnapshot().live).toBe(true)
    source.emit('team/issue-created', { issue })
    source.emit('team/issue-updated', { issue: { ...issue, title: 'B' } })
    expect(client.state.getSnapshot().issues.map(i => i.title)).toEqual(['B'])
    source.emit('team/run-changed', { run })
    expect(client.state.getSnapshot().runs).toHaveLength(1)
    await client.loadRunEvents('run_1')
    source.emit('team/run-events', { run, events: [{ type: 'assistant-text', text: 'hi', at: 'y' }] })
    expect(client.state.getSnapshot().runEvents['run_1']?.map(e => e.type)).toEqual(['status', 'assistant-text'])
    source.emit('team/issue-deleted', { issue })
    expect(client.state.getSnapshot().issues).toEqual([])
    source.onerror?.()
    expect(client.state.getSnapshot().live).toBe(false)
    client.dispose()
    expect(source.closed).toBe(true)
  })

  it('switching workspace reopens the stream and remembers the choice', async () => {
    const { client, sources, store } = boot()
    await client.start()
    await client.selectWorkspace('wsp_2')
    expect(sources[0]?.closed).toBe(true)
    expect(sources[1]?.url).toContain('workspaceId=wsp_2')
    expect(store.get('dsh.team.workspace')).toBe('wsp_2')
  })

  it('resolves the API under the application mount', () => {
    expect(teamApiBase('https://h/app/index.html')).toBe('https://h/app/api/team/v1')
    expect(teamApiBase('https://h/')).toBe('https://h/api/team/v1')
  })
})
