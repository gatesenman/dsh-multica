/** Shared daemon test helpers: a scripted backend and a fake web server. */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import type { RunAssignment, RunId, RunOutcome, RunReporter } from '@deepseek-ai/dsh-team-contracts'
import type { DaemonLogger, DaemonRunBackend, RunEnvironment } from '../src/index.ts'

export const quietLogger: DaemonLogger = { info() {}, debug() {}, warn() {} }

/** Backend that reports one event per run, optionally waiting for cancellation. */
export class ScriptedBackend implements DaemonRunBackend {
  readonly executed: { runId: RunId; environment: RunEnvironment | undefined; machine: string }[] = []
  readonly steered: string[] = []
  readonly aborted: RunId[] = []
  hang = false

  constructor(readonly provider: 'dsh' | 'codex' = 'dsh', private readonly machine = 'm') {}

  async detect(): Promise<{ cliVersion: string | null; models: readonly string[] }> {
    return { cliVersion: '1.0.0', models: ['m/x'] }
  }

  async execute(assignment: RunAssignment, reporter: RunReporter, signal: AbortSignal, environment?: RunEnvironment): Promise<RunOutcome> {
    this.executed.push({ runId: assignment.run.id, environment, machine: this.machine })
    await reporter.started({ workdir: environment?.workdir ?? '/nowhere', backendSessionRef: `s-${assignment.run.id}` })
    await reporter.events([{ type: 'assistant-text', text: `hello from ${this.machine}`, at: new Date().toISOString() }])
    if (this.hang) {
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve()
        signal.addEventListener('abort', () => resolve(), { once: true })
      })
      this.aborted.push(assignment.run.id)
      return { ok: false, reason: 'cancelled', message: 'aborted', backendSessionRef: null }
    }
    return { ok: true, resultSummary: `done ${assignment.run.id}`, usage: null, backendSessionRef: `s-${assignment.run.id}` }
  }

  async steer(_runId: RunId, text: string): Promise<boolean> {
    this.steered.push(text)
    return true
  }
}

interface Route { kind: string; path: string; handler: (req: IncomingMessage, res: ServerResponse) => unknown }
interface UpgradeRoute { path: string; handler: (req: IncomingMessage, socket: Duplex, head: Buffer) => unknown }

/** Provide a minimal `webServer` service backed by a real HTTP listener. */
export async function mountFakeWebServer(ctx: Context): Promise<{ origin: string; server: Server }> {
  const routes = new Set<Route>()
  const upgrades = new Set<UpgradeRoute>()
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname
    const route = [...routes].find(r => r.kind === 'exact' ? r.path === path : path === r.path || path.startsWith(`${r.path}/`))
    if (route === undefined) {
      res.statusCode = 404
      res.end()
      return
    }
    void route.handler(req, res)
  })
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname
    const route = [...upgrades].find(r => r.path === path)
    if (route === undefined) socket.destroy()
    else void route.handler(req, socket, head)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  await ctx.plugin({
    name: 'fake-web-server',
    apply(webCtx: Context) {
      webCtx.provide('webServer', {
        register(route: Route) { routes.add(route); return () => { routes.delete(route) } },
        registerUpgrade(route: UpgradeRoute) { upgrades.add(route); return () => { upgrades.delete(route) } },
      })
      webCtx.effect(() => () => { server.closeAllConnections(); server.close() })
    },
  })
  return { origin: `http://127.0.0.1:${port}`, server }
}
