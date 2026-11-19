/**
 * Daemon → Host transports for the contract daemon protocol: WebSocket (push
 * notifications on the same socket), HTTP fallback (long-poll notifications),
 * and in-process (embedded mode inside the team Host).
 */
import {
  DaemonNotification, DaemonRequest, TEAM_API_ROUTES,
} from '@deepseek-ai/dsh-team-contracts'
import {
  DAEMON_NOTIFICATIONS_PATH, DaemonWireError, errorPayload, parseHostFrame, parseResult,
  type DaemonPrincipal, type DaemonResult, type TeamRuntimeGateway,
} from '@deepseek-ai/dsh-team-runtime'
import WebSocket from 'ws'

/** Bidirectional channel to the Host. */
export interface DaemonTransport {
  /** Send one request and await its validated result; rejects with {@link DaemonWireError}. */
  request(request: DaemonRequest): Promise<DaemonResult>
  /** Begin receiving notifications for a registered machine (idempotent per machine). */
  listen(machineId: string, listener: (notification: DaemonNotification) => void): void
  /** Called after the transport re-establishes its connection (caller re-registers). */
  onReconnect(listener: () => void): void
  close(): Promise<void>
}

function wireError(error: unknown): DaemonWireError {
  if (error instanceof DaemonWireError) return error
  const payload = errorPayload(error)
  return new DaemonWireError(payload.code, payload.message)
}

/** Embedded mode: call the Host registry directly in this process. */
export class InProcessTransport implements DaemonTransport {
  private detach: (() => void) | undefined

  constructor(private readonly registry: TeamRuntimeGateway, private readonly principal: DaemonPrincipal) {}

  async request(request: DaemonRequest): Promise<DaemonResult> {
    try {
      // Round-trip through the wire schema so embedded runs see the same validation.
      const parsed = DaemonRequest.parse(JSON.parse(JSON.stringify(request)))
      return parseResult(parsed.method, JSON.parse(JSON.stringify(await this.registry.handleDaemonRequest(this.principal, parsed))))
    } catch (error: unknown) {
      throw wireError(error)
    }
  }

  listen(machineId: string, listener: (notification: DaemonNotification) => void): void {
    this.detach ??= this.registry.attachDaemon(this.principal, machineId, (n) => { listener(DaemonNotification.parse(n)) })
  }

  onReconnect(): void {}

  async close(): Promise<void> {
    this.detach?.()
    this.detach = undefined
  }
}

/** Connection options shared by the network transports. */
export interface NetworkTransportOptions {
  /** Host origin, e.g. `https://team.example.com`. */
  readonly serverUrl: string
  /** Daemon token sent as `Authorization: Bearer`. */
  readonly token: string
  /** Per-request timeout. */
  readonly requestTimeoutMs?: number
  /** Delay before reconnecting a dropped WebSocket. */
  readonly reconnectDelayMs?: number
  readonly onError?: (error: Error) => void
}

/** WebSocket at `/api/team/daemon/ws`; responses and pushes share the socket. */
export class WebSocketTransport implements DaemonTransport {
  private socket: WebSocket | undefined
  private opening: Promise<WebSocket> | undefined
  private nextId = 1
  private closed = false
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; method: DaemonRequest['method'] }>()
  private readonly listeners = new Set<(notification: DaemonNotification) => void>()
  private readonly reconnectListeners = new Set<() => void>()
  private everConnected = false

  constructor(private readonly options: NetworkTransportOptions) {}

  private url(): string {
    const url = new URL(TEAM_API_ROUTES.daemonSocket, this.options.serverUrl)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    return url.href
  }

  private connect(): Promise<WebSocket> {
    if (this.socket?.readyState === WebSocket.OPEN) return Promise.resolve(this.socket)
    this.opening ??= new Promise<WebSocket>((resolve, reject) => {
      const socket = new WebSocket(this.url(), { headers: { authorization: `Bearer ${this.options.token}` } })
      socket.once('open', () => {
        this.socket = socket
        this.opening = undefined
        const reconnect = this.everConnected
        this.everConnected = true
        resolve(socket)
        if (reconnect) for (const listener of this.reconnectListeners) listener()
      })
      socket.once('unexpected-response', (_req, res) => {
        this.opening = undefined
        reject(new DaemonWireError(res.statusCode === 401 ? 'unauthenticated' : res.statusCode === 403 ? 'forbidden' : 'unavailable',
          `daemon socket rejected with HTTP ${res.statusCode ?? 0}`))
        socket.terminate()
      })
      socket.once('error', (error) => {
        if (this.socket !== socket) {
          this.opening = undefined
          reject(new DaemonWireError('unavailable', error.message))
        } else {
          this.options.onError?.(error)
        }
      })
      socket.on('message', (data) => { this.onMessage(data.toString()) })
      socket.on('close', () => {
        if (this.socket === socket) this.socket = undefined
        for (const [id, entry] of this.pending) {
          entry.reject(new DaemonWireError('unavailable', 'daemon socket closed'))
          this.pending.delete(id)
        }
        if (!this.closed && this.everConnected) {
          setTimeout(() => {
            if (!this.closed) this.connect().catch((error: unknown) => { this.options.onError?.(wireError(error)) })
          }, this.options.reconnectDelayMs ?? 2_000).unref()
        }
      })
    })
    return this.opening
  }

  private onMessage(text: string): void {
    let frame
    try {
      frame = parseHostFrame(JSON.parse(text))
    } catch (error: unknown) {
      this.options.onError?.(wireError(error))
      return
    }
    if (frame.kind === 'notification') {
      for (const listener of this.listeners) listener(frame.notification)
      return
    }
    const id = typeof frame.frame.id === 'number' ? frame.frame.id : Number(frame.frame.id)
    const entry = this.pending.get(id)
    if (entry === undefined) return
    this.pending.delete(id)
    if ('error' in frame.frame) entry.reject(new DaemonWireError(frame.frame.error.code, frame.frame.error.message))
    else {
      try {
        entry.resolve(parseResult(entry.method, frame.frame.result))
      } catch (error: unknown) {
        entry.reject(wireError(error))
      }
    }
  }

  async request(request: DaemonRequest): Promise<DaemonResult> {
    if (this.closed) throw new DaemonWireError('unavailable', 'transport closed')
    const socket = await this.connect()
    const id = this.nextId++
    return new Promise<DaemonResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new DaemonWireError('unavailable', `${request.method} timed out`))
      }, this.options.requestTimeoutMs ?? 60_000)
      this.pending.set(id, {
        method: request.method,
        resolve: (value) => { clearTimeout(timer); resolve(value as DaemonResult) },
        reject: (error) => { clearTimeout(timer); reject(error) },
      })
      socket.send(JSON.stringify({ id, method: request.method, params: request.params }))
    })
  }

  listen(_machineId: string, listener: (notification: DaemonNotification) => void): void {
    this.listeners.add(listener)
  }

  onReconnect(listener: () => void): void {
    this.reconnectListeners.add(listener)
  }

  async close(): Promise<void> {
    this.closed = true
    const socket = this.socket
    this.socket = undefined
    if (socket === undefined) return
    await new Promise<void>((resolve) => {
      socket.once('close', () => { resolve() })
      socket.close()
      setTimeout(() => { socket.terminate(); resolve() }, 1_000).unref()
    })
  }
}

/** HTTP fallback: `POST /api/team/daemon/<method>` plus long-polled notifications. */
export class HttpTransport implements DaemonTransport {
  private readonly controller = new AbortController()
  private polling = false

  constructor(private readonly options: NetworkTransportOptions) {}

  private async post(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    const url = new URL(`${TEAM_API_ROUTES.daemonHttp}/${method}`, this.options.serverUrl)
    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'authorization': `Bearer ${this.options.token}` },
        body: JSON.stringify(params),
        signal: AbortSignal.any([this.controller.signal, AbortSignal.timeout(timeoutMs)]),
      })
    } catch (error: unknown) {
      throw new DaemonWireError('unavailable', error instanceof Error ? error.message : String(error))
    }
    const body = await response.json().catch(() => undefined) as { result?: unknown; error?: { code: string; message: string } } | undefined
    if (body?.error !== undefined) throw wireError(new DaemonWireError(body.error.code as never, body.error.message))
    if (!response.ok || body === undefined) throw new DaemonWireError('unavailable', `HTTP ${response.status}`)
    return body.result
  }

  async request(request: DaemonRequest): Promise<DaemonResult> {
    const result = await this.post(request.method, request.params, this.options.requestTimeoutMs ?? 60_000)
    try {
      return parseResult(request.method, result)
    } catch (error: unknown) {
      throw wireError(error)
    }
  }

  listen(machineId: string, listener: (notification: DaemonNotification) => void): void {
    if (this.polling) return
    this.polling = true
    const path = DAEMON_NOTIFICATIONS_PATH.slice(TEAM_API_ROUTES.daemonHttp.length + 1)
    void (async () => {
      while (!this.controller.signal.aborted) {
        try {
          const result = await this.post(path, { machineId, waitMs: 25_000 }, 35_000) as { notifications?: unknown[] }
          for (const raw of result.notifications ?? []) listener(DaemonNotification.parse(raw))
        } catch (error: unknown) {
          if (this.controller.signal.aborted) return
          this.options.onError?.(wireError(error))
          await new Promise(resolve => setTimeout(resolve, this.options.reconnectDelayMs ?? 2_000))
        }
      }
    })()
  }

  onReconnect(): void {}

  async close(): Promise<void> {
    this.controller.abort()
  }
}
