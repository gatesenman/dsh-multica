/** Opaque cursor pagination for services that return whole arrays. */
import type { Page } from '@deepseek-ai/dsh-team-contracts'
import { ApiError } from './errors.ts'

export const DEFAULT_PAGE_SIZE = 50
export const MAX_PAGE_SIZE = 200

/** Parse `?limit=`; absent → default, out of range → 400. */
export function parseLimit(raw: string | null): number {
  if (raw === null || raw === '') return DEFAULT_PAGE_SIZE
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1 || value > MAX_PAGE_SIZE) {
    throw new ApiError('invalid', `limit must be an integer from 1 to ${MAX_PAGE_SIZE}`)
  }
  return value
}

/** Encode an array offset as an opaque cursor. */
export function encodeOffsetCursor(offset: number): string {
  return Buffer.from(`o:${offset}`, 'utf8').toString('base64url')
}

/** Decode an offset cursor; malformed → 400. */
export function decodeOffsetCursor(cursor: string | null): number {
  if (cursor === null || cursor === '') return 0
  const match = /^o:(\d{1,9})$/.exec(Buffer.from(cursor, 'base64url').toString('utf8'))
  if (match === null) throw new ApiError('invalid', 'malformed cursor')
  return Number(match[1])
}

/**
 * Slice one page out of a complete array.
 * @param items - the complete, stably ordered result.
 * @param cursor - opaque cursor from a previous page, or null for the first page.
 * @param limit - page size.
 */
export function paginate<T>(items: readonly T[], cursor: string | null, limit: number): Page<T> {
  const offset = decodeOffsetCursor(cursor)
  const page = items.slice(offset, offset + limit)
  const next = offset + page.length
  return { items: page, nextCursor: next < items.length ? encodeOffsetCursor(next) : null }
}

/** Truncate a service-paginated page to `limit` without losing the service cursor semantics. */
export function pageOf<T>(page: Page<T>): Page<T> {
  return { items: page.items, nextCursor: page.nextCursor }
}
