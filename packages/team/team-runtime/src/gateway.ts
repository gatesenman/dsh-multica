/**
 * Daemon transports on `ctx.webServer`: the WebSocket gateway at
 * `TEAM_API_ROUTES.daemonSocket` and the HTTP fallback under
 * `TEAM_API_ROUTES.daemonHttp`. Both authenticate every connection/request
 * with `ctx.teamAuth` and require a daemon principal.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { TEAM_API_ROUTES, TeamError, type DaemonNotification, type DaemonRequest } from '@deepseek-ai/dsh-team-contracts'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'
import type { DaemonPrincipal, TeamRuntimeGateway } from './types.ts'
import { errorPayload, httpStatusOf, parseHttpRequest, parseRequestFrame } from './wire.ts'

/** Gateway knobs taken from the registry configuration. */
export interface GatewayOptions {
  readonly maxFrameBytes: number
  readonly reconnectGraceMs: number
  readonly heartbeatIntervalMs: number
}

/** Long-poll path for HTTP-fallback notifications (extension; see CONTRACT-REQUESTS.md WS-C). */
export const DAEMON_NOTIFICATIONS_PATH = TEAM_API_ROUTES.daemonNotifications

const MAX_POLL_WAIT_MS = 30_000
const MAX_QUEUED_NOTIFICATIONS = 1_000

async function authenticateDaemon(ctx: Context, headers: IncomingMessage['headers']): Promise<DaemonPrincipal> {
  const principal = await ctx.teamAuth.authenticate(headers)
  if (principal === null) throw new TeamError('unauthenticated', 'a daemon token is required')
  if (principal.kind !== 'daemon') throw new TeamError('forbidden', 'daemon credentials required')
  return principal
}

/** Machine id a request speaks for, used to attach push sinks to the connection. */
function machineOf(request: DaemonRequest): string | undefined {
  switch (request.method) {
    case 'register':
    case 'heartbeat':
    case 'deregister':
      return request.params.machineId
    default:
      return undefined
  }
}

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) {
        reject(new TeamError('invalid', `request body exceeds ${limit} bytes`))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => { resolve(Buffer.concat(chunks).toString('utf8')) })
    req.on('error', reject)
  })
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) })
  res.end(text)
}

/** One HTTP long-poll queue per machine, kept for `reconnectGraceMs` after the last poll. */
class PollQueue {
  readonly items: DaemonNotification[] = []
  waiter: (() => void) | undefined
  lastPollMs = Date.now()
  detach: (() => void) | undefined

  push(notification: DaemonNotification): void {
    if (this.items.length >= MAX_QUEUED_NOTIFICATIONS) this.items.shift()
    this.items.push(notification)
    this.waiter?.()
  }
}

/**
 * Mount both daemon transports for the lifetime of `ctx`.
 * @param ctx - context carrying `webServer` and `teamAuth`.
 * @param registry - the runtime registry handling requests.
 * @param options - frame bound and timing.
 */
export function mountGateway(ctx: Context, registry: TeamRuntimeGateway, options: GatewayOptions): void {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: options.maxFrameBytes })
  const polls = new Map<string, PollQueue>()

  const handleSocket = (socket: WebSocket, principal: DaemonPrincipal): void => {
    const detachers = new Map<string, () => void>()
    let alive = true
    const send = (frame: unknown): void => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(frame))
    }
    const ping = setInterval(() => {
      if (!alive) {
        socket.terminate()
        return
      }
      alive = false
      socket.ping()
    }, options.heartbeatIntervalMs)
    socket.on('pong', () => { alive = true })
    socket.on('message', (data: RawData) => {
      alive = true
      void (async () => {
        let decoded: unknown
        try {
          decoded = JSON.parse(data.toString())
        } catch {
          socket.close(1007, 'frames must be JSON')
          return
        }
        let id: string | number | undefined
        try {
          const parsed = parseRequestFrame(decoded)
          id = parsed.id
          const result = await registry.handleDaemonRequest(principal, parsed.request)
          const machineId = machineOf(parsed.request)
          if (machineId !== undefined && parsed.request.method !== 'deregister' && !detachers.has(machineId)) {
            detachers.set(machineId, registry.attachDaemon(principal, machineId, send))
          }
          if (machineId !== undefined && parsed.request.method === 'deregister') {
            detachers.get(machineId)?.()
            detachers.delete(machineId)
          }
          send({ id, result })
        } catch (error: unknown) {
          const fallback = decoded !== null && typeof decoded === 'object' && 'id' in decoded ? (decoded as { id: unknown }).id : undefined
          const frameId = id ?? (typeof fallback === 'string' || typeof fallback === 'number' ? fallback : undefined)
          if (frameId === undefined) {
            socket.close(1008, 'request frames need an id')
            return
          }
          send({ id: frameId, error: errorPayload(error) })
        }
      })()
    })
    socket.on('close', () => {
      clearInterval(ping)
      for (const detach of detachers.values()) detach()
      detachers.clear()
    })
    socket.on('error', (error) => { ctx.logger.warn(`team-runtime: daemon socket error: ${error.message}`) })
  }

  const upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    void authenticateDaemon(ctx, req.headers).then((principal) => {
      sockets.handleUpgrade(req, socket, head, (ws) => { handleSocket(ws, principal) })
    }, (error: unknown) => {
      const { code, message } = errorPayload(error)
      const status = httpStatusOf(code)
      socket.end(`HTTP/1.1 ${status} ${code}\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\n${message}`)
    })
  }

  const poll = async (principal: DaemonPrincipal, body: unknown): Promise<{ notifications: DaemonNotification[] }> => {
    const params = body as { machineId?: unknown; waitMs?: unknown } | null
    const machineId = typeof params?.machineId === 'string' ? params.machineId : undefined
    if (machineId === undefined || machineId === '') throw new TeamError('invalid', 'notifications polling needs machineId')
    const waitMs = Math.min(MAX_POLL_WAIT_MS, Math.max(0, typeof params?.waitMs === 'number' ? params.waitMs : 0))
    let queue = polls.get(machineId)
    if (queue === undefined) {
      const created = new PollQueue()
      created.detach = registry.attachDaemon(principal, machineId, (n) => { created.push(n) })
      polls.set(machineId, created)
      queue = created
    }
    queue.lastPollMs = Date.now()
    if (queue.items.length === 0 && waitMs > 0) {
      const current = queue
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, waitMs)
        function done(): void {
          clearTimeout(timer)
          current.waiter = undefined
          resolve()
        }
        current.waiter = done
      })
    }
    queue.lastPollMs = Date.now()
    return { notifications: queue.items.splice(0) }
  }

  const http = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      if (req.method !== 'POST') throw new TeamError('invalid', 'daemon endpoints accept POST only')
      const principal = await authenticateDaemon(ctx, req.headers)
      const path = new URL(req.url ?? '/', 'http://localhost').pathname
      const method = decodeURIComponent(path.slice(TEAM_API_ROUTES.daemonHttp.length + 1))
      const raw = await readBody(req, options.maxFrameBytes)
      let body: unknown
      try {
        body = raw === '' ? {} : JSON.parse(raw)
      } catch {
        throw new TeamError('invalid', 'request body must be JSON')
      }
      if (`${TEAM_API_ROUTES.daemonHttp}/${method}` === DAEMON_NOTIFICATIONS_PATH) {
        sendJson(res, 200, { result: await poll(principal, body) })
        return
      }
      const request = parseHttpRequest(method, body)
      const result = await registry.handleDaemonRequest(principal, request)
      if (request.method === 'deregister') {
        const queue = polls.get(request.params.machineId)
        queue?.detach?.()
        polls.delete(request.params.machineId)
      }
      sendJson(res, 200, { result })
    } catch (error: unknown) {
      const payload = errorPayload(error)
      sendJson(res, httpStatusOf(payload.code), { error: payload })
    }
  }

  ctx.effect(function* () {
    yield () => {
      for (const client of sockets.clients) client.terminate()
      sockets.close()
      for (const queue of polls.values()) {
        queue.detach?.()
        queue.waiter?.()
      }
      polls.clear()
    }
    const expiry = setInterval(() => {
      const now = Date.now()
      for (const [machineId, queue] of polls) {
        if (queue.waiter !== undefined || now - queue.lastPollMs < options.reconnectGraceMs) continue
        queue.detach?.()
        polls.delete(machineId)
      }
    }, Math.min(options.reconnectGraceMs, 60_000))
    yield () => clearInterval(expiry)
    yield ctx.webServer.registerUpgrade({ path: TEAM_API_ROUTES.daemonSocket, handler: upgrade })
    yield ctx.webServer.register({ kind: 'prefix', path: TEAM_API_ROUTES.daemonHttp, handler: http })
  }, 'team-runtime: daemon gateway')
}
