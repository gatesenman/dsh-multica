/** Test harness: the real handler on an ephemeral node:http server over the in-memory fakes. */
/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-member-access, typescript/no-unsafe-call,
   typescript/no-unsafe-return, typescript/no-unsafe-argument -- JSON response bodies are asserted structurally. */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createTeamApiHandler, type TeamApiHandlerOptions } from '../src/handler.ts'
import { TeamEventHub } from '../src/sse.ts'
import { createFakeTeam, type FakeTeam } from './fakes/index.ts'

/** Loosely typed JSON response body; tests assert its shape structurally. */
// oxlint-disable-next-line typescript/no-explicit-any -- response bodies are asserted structurally in tests
export type Json = any

export interface Harness {
  readonly team: FakeTeam
  readonly hub: TeamEventHub
  readonly base: string
  call(
    token: string | null, method: string, path: string, body?: unknown, headers?: Record<string, string>,
  ): Promise<{ status: number; json: Json }>
  close(): Promise<void>
}

/** Boot one API server. `localOwner` mirrors the plugin config. */
export async function startHarness(options: { localOwner?: boolean; maxBodyBytes?: number; operator?: TeamApiHandlerOptions['operator'] } = {}): Promise<Harness> {
  const ref: { hub?: TeamEventHub } = {}
  const team = createFakeTeam((name, ...args) => { ref.hub?.publish(name, args) })
  const hub = new TeamEventHub(() => team.services, 60_000)
  ref.hub = hub
  const handler = createTeamApiHandler({
    services: () => team.services, hub, maxBodyBytes: options.maxBodyBytes ?? 1024 * 1024, localOwner: options.localOwner ?? false,
    ...options.operator === undefined ? {} : { operator: options.operator },
    onError: (error) => { throw error },
  })
  const server: Server = createServer((req, res) => { void handler(req, res) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/team/v1`
  return {
    team, hub, base,
    async call(token, method, path, body, headers = {}) {
      const response = await fetch(`${base}${path}`, {
        method,
        headers: {
          ...token === null ? {} : { authorization: `Bearer ${token}` },
          ...body === undefined ? {} : { 'content-type': 'application/json' },
          ...headers,
        },
        ...body === undefined ? {} : { body: JSON.stringify(body) },
      })
      const text = await response.text()
      return { status: response.status, json: text === '' ? null : JSON.parse(text) }
    },
    async close() {
      hub.close()
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => { resolve() }))
    },
  }
}
