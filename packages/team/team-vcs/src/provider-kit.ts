/**
 * Shared helpers for `TeamVcsProvider` implementations: header access,
 * constant-time signature checks, JSON parsing, and authenticated JSON fetch
 * with TeamError mapping. Providers stay free of network state; tests pass a
 * fake `fetch`.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { TeamError } from '@deepseek-ai/dsh-team-contracts'
import type { CiState } from '@deepseek-ai/dsh-team-contracts'

/** Minimal fetch signature providers depend on. */
export type FetchLike = (input: string, init: RequestInit) => Promise<Response>

/** Host capabilities a provider is constructed with. */
export interface ProviderEnv {
  /** Resolve a credential reference name to its value (undefined when unset). */
  readonly resolveCredential: (ref: string) => Promise<string | undefined>
  readonly fetch: FetchLike
}

/** One header value, case-insensitive. */
export function headerValue(headers: Readonly<Record<string, string | undefined>>, name: string): string | undefined {
  const key = name.toLowerCase()
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === key && v !== undefined && v !== '') return v.trim()
  return undefined
}

/** Lower-case hex HMAC-SHA256 of the raw body. */
export function hmacSha256Hex(secret: string, rawBody: Uint8Array): string {
  return createHmac('sha256', secret).update(rawBody).digest('hex')
}

/** Constant-time string comparison (length leaks only). */
export function constantTimeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8')
  const right = Buffer.from(b, 'utf8')
  return left.length === right.length && timingSafeEqual(left, right)
}

/** Resolve a required secret or fail as `unavailable`. */
export async function requireCredential(env: ProviderEnv, ref: string): Promise<string> {
  const value = await env.resolveCredential(ref)
  if (value === undefined || value === '') throw new TeamError('unavailable', `credential ${ref} is not set`)
  return value
}

/** Parse a UTF-8 JSON object body or fail as `invalid`. */
export function parseJsonObject(rawBody: Uint8Array): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBody))
  } catch {
    throw new TeamError('invalid', 'webhook body is not valid UTF-8 JSON')
  }
  if (!isRecord(parsed)) throw new TeamError('invalid', 'webhook body must be a JSON object')
  return parsed
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Field accessors that never throw on shape drift. */
export function str(value: unknown, key: string): string | undefined {
  const field = isRecord(value) ? value[key] : undefined
  return typeof field === 'string' ? field : undefined
}
export function num(value: unknown, key: string): number | undefined {
  const field = isRecord(value) ? value[key] : undefined
  return typeof field === 'number' && Number.isFinite(field) ? field : undefined
}
export function obj(value: unknown, key: string): Record<string, unknown> | undefined {
  const field = isRecord(value) ? value[key] : undefined
  return isRecord(field) ? field : undefined
}
export function bool(value: unknown, key: string): boolean | undefined {
  const field = isRecord(value) ? value[key] : undefined
  return typeof field === 'boolean' ? field : undefined
}

/** Non-negative integer or null. */
export function count(value: unknown, key: string): number | null {
  const n = num(value, key)
  return n !== undefined && Number.isInteger(n) && n >= 0 ? n : null
}

/**
 * GET a JSON document; 401/403 → `invalid` (token rejected), 404 → `not_found`,
 * other failures → `unavailable`.
 */
export async function getJson(env: ProviderEnv, url: string, headers: Record<string, string>, signal: AbortSignal): Promise<unknown> {
  let response: Response
  try {
    response = await env.fetch(url, { method: 'GET', headers: { accept: 'application/json', 'user-agent': 'dsh-team-vcs', ...headers }, signal })
  } catch (error: unknown) {
    if (signal.aborted) throw error
    throw new TeamError('unavailable', `request to ${new URL(url).host} failed`)
  }
  if (response.status === 401 || response.status === 403) throw new TeamError('invalid', `the host rejected the token (HTTP ${String(response.status)})`)
  if (response.status === 404) throw new TeamError('not_found', `not found on the host: ${new URL(url).pathname}`)
  if (!response.ok) throw new TeamError('unavailable', `the host answered HTTP ${String(response.status)}`)
  try {
    return await response.json()
  } catch {
    throw new TeamError('unavailable', 'the host answered with invalid JSON')
  }
}

/** Join an API base and a path without doubling slashes. */
export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`
}

/** Combine several CI signals: failure > pending > success > neutral > unknown. */
export function combineCi(states: readonly CiState[]): CiState {
  for (const state of ['failure', 'pending', 'success', 'neutral'] as const) if (states.includes(state)) return state
  return 'unknown'
}

/** Normalize a PR web URL for comparison (no query, fragment, or trailing slash; lower-case host). */
export function normalizeWebUrl(url: string): string | null {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    return `${parsed.protocol}//${parsed.host.toLowerCase()}${parsed.pathname.replace(/\/+$/, '')}`
  } catch {
    return null
  }
}
