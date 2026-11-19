/* oxlint-disable
   typescript/no-explicit-any, typescript/no-unsafe-member-access, typescript/no-unsafe-assignment,
   typescript/no-unsafe-argument, typescript/no-unsafe-return
   -- recorded platform payloads are untyped JSON */
/**
 * Fake platform servers for adapter tests: one loopback HTTP server that
 * records requests and answers through a route table, with a `ws`
 * WebSocketServer on the same port. Every test owns and closes its server.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocketServer, type WebSocket } from 'ws'

export interface RecordedRequest {
  readonly method: string
  readonly path: string
  readonly query: URLSearchParams
  readonly headers: IncomingMessage['headers']
  readonly body: string
  json(): any
}

export type RouteHandler = (request: RecordedRequest) => { status?: number; body: unknown } | Promise<{ status?: number; body: unknown }>

export interface FakePlatform {
  readonly httpUrl: string
  readonly wsUrl: string
  readonly requests: RecordedRequest[]
  readonly sockets: WebSocket[]
  route(method: string, path: string, handler: RouteHandler): void
  /** Resolves with the next WebSocket connection (or one already accepted but not yet taken). */
  nextSocket(timeoutMs?: number): Promise<WebSocket>
  /** Wait until a request for `path` was recorded `count` times. */
  waitForRequest(path: string, count?: number, timeoutMs?: number): Promise<RecordedRequest>
  close(): Promise<void>
}

export async function startFakePlatform(): Promise<FakePlatform> {
  const routes = new Map<string, RouteHandler>()
  const requests: RecordedRequest[] = []
  const sockets: WebSocket[] = []
  const pending: WebSocket[] = []
  const socketWaiters: ((socket: WebSocket) => void)[] = []
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://local')
      const body = Buffer.concat(chunks).toString('utf8')
      const recorded: RecordedRequest = {
        method: req.method ?? 'GET', path: url.pathname, query: url.searchParams, headers: req.headers, body,
        json: () => JSON.parse(body),
      }
      requests.push(recorded)
      const handler = routes.get(`${recorded.method} ${recorded.path}`) ?? routes.get(`* ${recorded.path}`)
      void Promise.resolve(handler === undefined ? { status: 404, body: { error: 'no route' } } : handler(recorded)).then((result) => {
        if (res.destroyed) return
        res.writeHead(result.status ?? 200, { 'content-type': 'application/json' })
        res.end(typeof result.body === 'string' ? result.body : JSON.stringify(result.body))
      })
    })
  })
  const wss = new WebSocketServer({ server })
  wss.on('connection', (socket, req) => {
    if (req.url !== undefined) (socket as WebSocket & { requestUrl?: string }).requestUrl = req.url
    sockets.push(socket)
    const waiter = socketWaiters.shift()
    if (waiter !== undefined) waiter(socket)
    else pending.push(socket)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    httpUrl: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}`,
    requests,
    sockets,
    route(method, path, handler) { routes.set(`${method} ${path}`, handler) },
    nextSocket(timeoutMs = 3000) {
      const ready = pending.shift()
      if (ready !== undefined) return Promise.resolve(ready)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { reject(new Error('no WebSocket connection arrived')) }, timeoutMs)
        socketWaiters.push((socket) => {
          clearTimeout(timer)
          resolve(socket)
        })
      })
    },
    async waitForRequest(path, count = 1, timeoutMs = 3000) {
      const deadline = Date.now() + timeoutMs
      for (;;) {
        const matching = requests.filter(r => r.path === path)
        if (matching.length >= count) return matching[count - 1]!
        if (Date.now() > deadline) throw new Error(`expected ${count} request(s) to ${path}, saw ${requests.map(r => r.path).join(', ')}`)
        await new Promise(resolve => setTimeout(resolve, 5))
      }
    },
    async close() {
      for (const socket of wss.clients) socket.terminate()
      await new Promise<void>((resolve) => { wss.close(() => { resolve() }) })
      server.closeAllConnections()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    },
  }
}

/** Collect JSON frames a socket receives. */
export function collectFrames(
  socket: WebSocket,
): { frames: any[]; next(predicate?: (frame: any) => boolean, timeoutMs?: number): Promise<any> } {
  const frames: any[] = []
  let cursor = 0
  socket.on('message', (data, isBinary) => {
    frames.push(isBinary ? data : JSON.parse((data as Buffer).toString('utf8')))
  })
  return {
    frames,
    async next(predicate = () => true, timeoutMs = 3000) {
      const deadline = Date.now() + timeoutMs
      for (;;) {
        while (cursor < frames.length) {
          const frame = frames[cursor++]
          if (predicate(frame)) return frame
        }
        if (Date.now() > deadline) throw new Error(`no matching frame; saw ${JSON.stringify(frames).slice(0, 500)}`)
        await new Promise(resolve => setTimeout(resolve, 5))
      }
    },
  }
}

/** Secret resolver double for providers: name → value. */
export function staticSecrets(values: Record<string, string>) {
  return async (_installation: unknown, name: string): Promise<string> => {
    const value = values[name]
    if (value === undefined) throw new Error(`no secret ${name}`)
    return value
  }
}
