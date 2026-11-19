/** HTTP client for `/api/team/v1`: bearer token, JSON bodies, and the `{ error: { code, message } }` envelope. */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

/** A non-2xx answer from the server. */
export class TeamApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
    this.name = 'TeamApiError'
  }
}

export interface TeamClientOptions {
  /** Server origin, e.g. `https://team.example.com`. */
  readonly serverUrl: string
  readonly token: string | undefined
  readonly fetch: FetchLike
}

export interface Page<T> {
  readonly items: readonly T[]
  readonly nextCursor: string | null
}

export class TeamClient {
  readonly base: string

  constructor(private readonly options: TeamClientOptions) {
    this.base = `${options.serverUrl.replace(/\/+$/, '')}/api/team/v1`
  }

  /**
   * One request.
   * @param method - HTTP method.
   * @param path - path below `/api/team/v1`, starting with `/`.
   * @param body - JSON body.
   */
  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json' }
    if (this.options.token !== undefined && this.options.token !== '') headers['authorization'] = `Bearer ${this.options.token}`
    if (body !== undefined) headers['content-type'] = 'application/json'
    let response: Response
    try {
      response = await this.options.fetch(`${this.base}${path}`, {
        method, headers, ...body === undefined ? {} : { body: JSON.stringify(body) },
      })
    } catch (error) {
      throw new TeamApiError(0, 'unreachable', `cannot reach ${this.options.serverUrl}: ${error instanceof Error ? error.message : String(error)}`)
    }
    const text = await response.text()
    let json: unknown = null
    if (text !== '') {
      try {
        json = JSON.parse(text)
      } catch {
        throw new TeamApiError(response.status, 'invalid_response', `server answered ${response.status} with a non-JSON body`)
      }
    }
    if (!response.ok) {
      const error = (json as { error?: { code?: string; message?: string } } | null)?.error
      throw new TeamApiError(response.status, error?.code ?? 'http_error', error?.message ?? `HTTP ${response.status}`)
    }
    return json as T
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>('GET', path)
  }

  post<T>(path: string, body: unknown = {}): Promise<T> {
    return this.request<T>('POST', path, body)
  }

  patch<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>('PATCH', path, body)
  }

  delete<T>(path: string): Promise<T> {
    return this.request<T>('DELETE', path)
  }

  /** Follow cursors until `max` items are collected. */
  async all<T>(path: string, max = 1000): Promise<T[]> {
    const items: T[] = []
    let cursor: string | null = null
    do {
      const sep = path.includes('?') ? '&' : '?'
      const page: Page<T> = await this.get<Page<T>>(`${path}${sep}limit=200${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`)
      items.push(...page.items)
      cursor = page.nextCursor
    } while (cursor !== null && items.length < max)
    return items.slice(0, max)
  }
}
