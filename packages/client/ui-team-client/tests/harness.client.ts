/**
 * Client-side handle on the team API test harness (`team-api/tests/harness.ts`):
 * the real `/api/team/v1` handler on an ephemeral HTTP server over the
 * in-memory fakes. The harness is host code, so it is loaded at runtime
 * through a computed specifier and typed here by the slice the web specs use;
 * the client program never type-checks host sources.
 */
import { useSyncExternalStore } from 'react'
import { TeamClient, type EventSourceLike } from '../src/client/service.ts'
import type { TeamSnapshot } from '../src/client/types.ts'

interface SeedUser { readonly user: { readonly id: string }; readonly token: string }

/** The slice of the host harness the web specs drive. */
export interface WebHarness {
  readonly base: string
  readonly team: {
    addUser(displayName: string, email?: string): SeedUser
    addWorkspace(
      owner: SeedUser['user'], slug: string, prefix: string, members?: readonly { user: SeedUser['user']; role: string }[],
    ): { readonly id: string }
    addRuntime(workspaceId: string, ownerId: string, models?: readonly string[]): { readonly id: string }
    /** The fake services, driven directly to simulate the daemon and the dispatcher's write-back. */
    readonly services: {
      readonly teamRuns: {
        markRunning(runId: string, info: { workdir: string; backendSessionRef: string | null }): Promise<unknown>
        appendEvents(runId: string, events: readonly unknown[]): Promise<void>
        complete(runId: string, result: { resultSummary: string | null; usage: null; backendSessionRef: string | null }): Promise<unknown>
      }
      readonly teamChat: {
        appendReply(chatSessionId: string, author: unknown, text: string, runId: string | null): Promise<unknown>
      }
      readonly teamAutopilots: {
        update(principal: unknown, autopilotId: string, patch: Record<string, unknown>): Promise<unknown>
      }
      readonly teamBoard: {
        updateIssue(principal: unknown, issueId: string, patch: Record<string, unknown>): Promise<unknown>
      }
    }
  }
  // oxlint-disable-next-line typescript/no-explicit-any -- JSON response bodies are asserted structurally
  call(token: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; json: any }>
  close(): Promise<void>
}

// A non-literal specifier keeps the host module out of the client program; vite resolves it relative to this file.
const HARNESS: string = '../../../team/team-api/tests/harness.ts'

export async function startWebHarness(): Promise<WebHarness> {
  const mod = await import(/* @vite-ignore */ HARNESS) as { startHarness: () => Promise<WebHarness> }
  return mod.startHarness()
}

/** A TeamClient that authenticates every request with `token`. */
export function bearerClient(base: string, token: string): TeamClient {
  return new TeamClient({
    base,
    fetch: (input, init) => fetch(input, { ...init, headers: { ...init?.headers as Record<string, string>, authorization: `Bearer ${token}` } }),
  })
}

/**
 * A fetch-based EventSource (Node has no global one): bearer-authenticated, parses `event:`/`data:` frames.
 * Each instance keeps one streaming request open until `close()`.
 */
class FetchEventSource implements EventSourceLike {
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  private readonly listeners = new Map<string, ((event: MessageEvent<string>) => void)[]>()
  private readonly abort = new AbortController()

  constructor(url: string, token: string) {
    void this.run(url, token)
  }

  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void {
    this.listeners.set(type, [...this.listeners.get(type) ?? [], listener])
  }

  close(): void {
    this.abort.abort()
  }

  private async run(url: string, token: string): Promise<void> {
    try {
      const response = await fetch(url, { headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' }, signal: this.abort.signal })
      if (!response.ok || response.body === null) throw new Error(`SSE HTTP ${response.status}`)
      this.onopen?.()
      const decoder = new TextDecoder()
      let buffer = ''
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true })
        let end = buffer.indexOf('\n\n')
        while (end !== -1) {
          this.dispatch(buffer.slice(0, end))
          buffer = buffer.slice(end + 2)
          end = buffer.indexOf('\n\n')
        }
      }
    } catch {
      if (!this.abort.signal.aborted) this.onerror?.()
    }
  }

  private dispatch(frame: string): void {
    let type = 'message'
    const data: string[] = []
    for (const line of frame.split('\n')) {
      if (line.startsWith('event:')) type = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
    }
    if (data.length === 0) return
    for (const listener of this.listeners.get(type) ?? []) listener({ data: data.join('\n') } as MessageEvent<string>)
  }
}

/** A TeamClient over `token` that also keeps the live `/events` stream open (dispose it at the end of the spec). */
export function liveClient(base: string, token: string): TeamClient {
  return new TeamClient({
    base,
    fetch: (input, init) => fetch(input, { ...init, headers: { ...init?.headers as Record<string, string>, authorization: `Bearer ${token}` } }),
    eventSource: url => new FetchEventSource(url, token),
  })
}

/** Test stand-in for the slot framework's `useTeam(selector)` hook. */
export function teamHook(client: TeamClient) {
  return <R>(selector: (s: TeamSnapshot) => R): R =>
    useSyncExternalStore(client.state.subscribe, () => selector(client.state.getSnapshot()))
}
