/**
 * Transport helpers shared by the `team-channel-*` providers: a reconnecting
 * WebSocket session loop, bounded JSON HTTP calls, abortable sleeps, secret
 * resolution through `ctx.credentials`, and platform-limit text chunking.
 * @module @deepseek-ai/dsh-team-channels/transport
 */
import type { ChannelInstallation } from '@deepseek-ai/dsh-team-contracts'
import type { ChannelFetch, ChannelSecretResolver, ChannelSocket, ChannelSocketFactory } from './types.ts'

/** A non-retryable provider failure (bad credentials, missing configuration). The service backs off long and logs it. */
export class ChannelFatalError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ChannelFatalError'
  }
}

/** A failed platform HTTP call; `status` is the HTTP status (0 when the platform answered 200 with an error body). */
export class ChannelHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = 'ChannelHttpError'
  }
}

/** Minimal logger the transports write diagnostics to. */
export interface ChannelLogger {
  warn(format: unknown, ...args: unknown[]): void
  debug(format: unknown, ...args: unknown[]): void
}

/**
 * Sleep for `ms`, waking early when `signal` aborts.
 * @returns true when the full delay elapsed, false when aborted.
 */
/**
 * Read `signal.aborted` afresh. TypeScript keeps the narrowing from an earlier
 * check across `await`, but the signal can abort while a call is in flight.
 */
export function isAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

export function sleep(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve(false)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve(true)
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** Exponential backoff: `initial * 2^(attempt-1)`, capped at `max`. */
export function backoffDelay(attempt: number, initialMs: number, maxMs: number): number {
  if (attempt <= 0) return 0
  return Math.min(maxMs, initialMs * 2 ** Math.min(attempt - 1, 30))
}

/** Options for {@link requestJson}. */
export interface RequestJsonOptions {
  readonly method?: string
  readonly headers?: Readonly<Record<string, string>>
  /** JSON-serialized when an object; sent verbatim when a string or URLSearchParams. */
  readonly body?: unknown
  readonly signal?: AbortSignal
  /** Per-request timeout; default 30 s. Long polls pass their own. */
  readonly timeoutMs?: number
}

/**
 * Perform one HTTP call and parse a JSON response.
 * @throws ChannelFatalError on 401/403; ChannelHttpError on any other non-2xx or a non-JSON body.
 */
export async function requestJson<T>(fetchImpl: ChannelFetch, url: string, options: RequestJsonOptions = {}): Promise<T> {
  const headers: Record<string, string> = { ...options.headers }
  let body: BodyInit | undefined
  if (typeof options.body === 'string' || options.body instanceof URLSearchParams) {
    body = options.body
  } else if (options.body !== undefined) {
    body = JSON.stringify(options.body)
    headers['content-type'] ??= 'application/json; charset=utf-8'
  }
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 30_000)
  const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout])
  const response = await fetchImpl(url, { method: options.method ?? (body === undefined ? 'GET' : 'POST'), headers, body: body ?? null, signal })
  const text = await response.text()
  if (response.status === 401 || response.status === 403) {
    throw new ChannelFatalError(`${new URL(url).pathname}: HTTP ${response.status}`)
  }
  if (!response.ok) throw new ChannelHttpError(response.status, `${new URL(url).pathname}: HTTP ${response.status} ${text.slice(0, 200)}`)
  try {
    return JSON.parse(text) as T
  } catch {
    throw new ChannelHttpError(response.status, `${new URL(url).pathname}: response is not JSON`)
  }
}

/** Structural subset of `ctx.credentials` used to resolve installation secrets. */
export interface ChannelCredentialReader {
  resolve(ref: never): Promise<{ value: string } | undefined>
}

/**
 * Build a resolver for installation secrets through `ctx.credentials`. Resolution is per call, so a rotated secret reaches
 * the next connection without restarting the installation.
 */
export function createSecretResolver(credentials: () => ChannelCredentialReader): ChannelSecretResolver {
  return async (installation: ChannelInstallation, name: string): Promise<string> => {
    const ref = installation.credentialRefs[name]
    if (ref === undefined) throw new ChannelFatalError(`installation ${installation.id} has no "${name}" credential`)
    const resolved = await credentials().resolve(ref as never)
    if (resolved === undefined || resolved.value === '') {
      throw new ChannelFatalError(`credential ${ref} for installation ${installation.id} is not configured`)
    }
    return resolved.value
  }
}

/** Required non-secret installation setting. */
export function requireSetting(installation: ChannelInstallation, name: string): string {
  const value = installation.settings[name]
  if (value === undefined || value === '') throw new ChannelFatalError(`installation ${installation.id} needs settings.${name}`)
  return value
}

/** Strip one trailing slash so `${base}/path` joins cleanly. */
export function baseUrl(installation: ChannelInstallation, fallback: string): string {
  return (installation.settings.apiBaseUrl ?? fallback).replace(/\/+$/, '')
}

/**
 * Split text into chunks of at most `maxChars` code points, preferring newline then space boundaries. Empty text yields
 * no chunks.
 */
export function chunkText(text: string, maxChars: number): string[] {
  if (maxChars < 1) throw new RangeError('maxChars must be positive')
  const chunks: string[] = []
  let rest = Array.from(text)
  while (rest.length > maxChars) {
    const window = rest.slice(0, maxChars)
    let cut = window.lastIndexOf('\n')
    if (cut < maxChars / 2) cut = window.lastIndexOf(' ')
    if (cut < maxChars / 2) cut = maxChars
    chunks.push(rest.slice(0, cut).join('').trimEnd())
    rest = rest.slice(cut)
    while (rest[0] === '\n' || rest[0] === ' ') rest = rest.slice(1)
  }
  const last = rest.join('')
  if (last.trim() !== '') chunks.push(last)
  return chunks.filter(chunk => chunk !== '')
}

/** Handlers for one live socket connection, built per connection by {@link ReconnectingSocketOptions.session}. */
export interface SocketSessionHandlers {
  /** Called for each frame in arrival order; a returned promise delays the next frame. */
  onMessage(data: string | ArrayBuffer): void | Promise<void>
  onOpen?(): void
  onClose?(): void
  /** Heartbeat period; `heartbeat` is called on this interval while open. */
  readonly heartbeatMs?: number
  heartbeat?(): void
}

/** Options for {@link runReconnectingSocket}. */
export interface ReconnectingSocketOptions {
  /** Diagnostic label, e.g. `slack:<installationId>`. */
  readonly label: string
  readonly signal: AbortSignal
  /** Obtain a fresh connection URL (tickets are single-use on most platforms). */
  open(signal: AbortSignal): Promise<string>
  session(socket: ChannelSocket, controls: { reconnect(reason: string): void }): SocketSessionHandlers
  readonly socketFactory?: ChannelSocketFactory
  readonly logger?: ChannelLogger
  /** Backoff after failed attempts; default 1 s doubling to 60 s. */
  readonly initialBackoffMs?: number
  readonly maxBackoffMs?: number
  /** Delay before reconnecting after a connection that did open; default 500 ms. */
  readonly reconnectDelayMs?: number
}

/**
 * Keep one WebSocket session alive until `signal` aborts: open → session → on close reconnect with backoff.
 * Resolves after abort; rejects only with {@link ChannelFatalError} from `open` or a handler.
 */
export async function runReconnectingSocket(options: ReconnectingSocketOptions): Promise<void> {
  const { signal } = options
  const Factory = options.socketFactory ?? (globalThis.WebSocket as unknown as ChannelSocketFactory)
  let attempt = 0
  while (!signal.aborted) {
    let opened = false
    try {
      const url = await options.open(signal)
      if (isAborted(signal)) break
      opened = await connectOnce(Factory, url, options)
    } catch (error) {
      if (error instanceof ChannelFatalError) throw error
      if (isAborted(signal)) break
      options.logger?.warn('%s: connection failed: %s', options.label, error instanceof Error ? error.message : String(error))
    }
    if (isAborted(signal)) break
    attempt = opened ? 0 : attempt + 1
    const delay = opened
      ? (options.reconnectDelayMs ?? 500)
      : backoffDelay(attempt, options.initialBackoffMs ?? 1000, options.maxBackoffMs ?? 60_000)
    await sleep(delay, signal)
  }
}

/** Run one connection; resolves with whether it opened, after it closed. Rejects with a fatal handler error. */
function connectOnce(Factory: ChannelSocketFactory, url: string, options: ReconnectingSocketOptions): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const { signal } = options
    const socket = new Factory(url)
    socket.binaryType = 'arraybuffer'
    let opened = false
    let fatal: ChannelFatalError | undefined
    let heartbeat: ReturnType<typeof setInterval> | undefined
    let chain: Promise<void> = Promise.resolve()
    const close = (code: number, reason: string): void => {
      try {
        socket.close(code, reason)
      } catch {
        // Closing an already-closing socket is not an error worth surfacing.
      }
    }
    let settled = false
    let graceTimer: ReturnType<typeof setTimeout> | undefined
    const settle = (): void => {
      if (settled) return
      settled = true
      if (heartbeat !== undefined) clearInterval(heartbeat)
      if (graceTimer !== undefined) clearTimeout(graceTimer)
      signal.removeEventListener('abort', onAbort)
      void chain.then(() => {
        if (fatal !== undefined) reject(fatal)
        else resolve(opened)
      })
    }
    const onAbort = (): void => {
      // A socket still CONNECTING closes once the handshake settles; never let shutdown wait on a peer.
      if (socket.readyState !== 0) close(1000, 'shutdown')
      graceTimer = setTimeout(settle, 1000)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    const handlers = options.session(socket, {
      reconnect: (reason) => {
        options.logger?.debug('%s: reconnect requested (%s)', options.label, reason)
        close(4000, 'reconnect')
      },
    })
    socket.addEventListener('open', () => {
      opened = true
      if (signal.aborted) {
        close(1000, 'shutdown')
        return
      }
      handlers.onOpen?.()
      if (handlers.heartbeatMs !== undefined && handlers.heartbeat !== undefined) {
        heartbeat = setInterval(() => {
          try {
            handlers.heartbeat?.()
          } catch (error) {
            options.logger?.warn('%s: heartbeat failed: %s', options.label, String(error))
          }
        }, handlers.heartbeatMs)
      }
    })
    socket.addEventListener('message', (event) => {
      const data = event.data as string | ArrayBuffer
      chain = chain.then(() => handlers.onMessage(data)).catch((error: unknown) => {
        if (error instanceof ChannelFatalError) {
          fatal = error
          close(1000, 'fatal')
          return
        }
        options.logger?.warn('%s: frame handling failed: %s', options.label, error instanceof Error ? error.message : String(error))
      })
    })
    socket.addEventListener('error', () => {
      // A 'close' event always follows; the loop decides on reconnecting there.
    })
    socket.addEventListener('close', () => {
      if (settled) return
      handlers.onClose?.()
      settle()
    })
  })
}

/** Decode a text or binary frame as UTF-8. */
export function frameText(data: string | ArrayBuffer | Uint8Array): string {
  return typeof data === 'string' ? data : new TextDecoder().decode(data)
}
