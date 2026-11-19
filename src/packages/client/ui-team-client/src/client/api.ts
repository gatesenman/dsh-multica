/** Same-origin JSON transport for `/api/team/v1` (the browser's Web cookie authenticates in local-owner mode). */

export class TeamRequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
    this.name = 'TeamRequestError'
  }
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export class TeamApi {
  /**
   * @param base - absolute `/api/team/v1` URL under the application mount.
   * @param fetcher - fetch implementation (tests pass a stub).
   */
  constructor(readonly base: string, private readonly fetcher: FetchLike) {}

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await this.fetcher(`${this.base}${path}`, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? { accept: 'application/json' } : { accept: 'application/json', 'content-type': 'application/json' },
      ...body === undefined ? {} : { body: JSON.stringify(body) },
    })
    const text = await response.text()
    let json: unknown = null
    if (text !== '') {
      try {
        json = JSON.parse(text)
      } catch {
        throw new TeamRequestError(response.status, 'invalid_response', `HTTP ${response.status}`)
      }
    }
    if (!response.ok) {
      const error = (json as { error?: { code?: string; message?: string } } | null)?.error
      throw new TeamRequestError(response.status, error?.code ?? 'http_error', error?.message ?? `HTTP ${response.status}`)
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

  /** Collect every page of a list route (bounded). */
  async all<T>(path: string, max = 2000): Promise<T[]> {
    const items: T[] = []
    let cursor: string | null = null
    do {
      const sep = path.includes('?') ? '&' : '?'
      const page: { items: T[]; nextCursor: string | null } = await this.get(
        `${path}${sep}limit=200${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`)
      items.push(...page.items)
      cursor = page.nextCursor
    } while (cursor !== null && items.length < max)
    return items
  }
}
