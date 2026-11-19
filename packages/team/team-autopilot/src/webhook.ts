/**
 * Pure webhook helpers: URL tokens, HMAC verification, idempotency keys, and
 * event/action inference + filter matching.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { AutopilotTrigger } from '@deepseek-ai/dsh-team-contracts'
import type { WebhookHeaders } from './types.ts'

type WebhookTrigger = Extract<AutopilotTrigger, { kind: 'webhook' }>

/** Create a fresh URL token (256 random bits, base64url). */
export function generateWebhookToken(): string {
  return randomBytes(32).toString('base64url')
}

/** SHA-256 hex of a URL token; only this hash is stored. */
export function hashWebhookToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

/** Last four characters of a token, shown in the UI to tell tokens apart. */
export function webhookTokenHint(token: string): string {
  return token.slice(-4)
}

/** Read one header (case-insensitive key, first value). */
export function header(headers: WebhookHeaders, name: string): string | undefined {
  const key = name.toLowerCase()
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() !== key || v === undefined) continue
    const value = typeof v === 'string' ? v : v[0]
    if (value !== undefined && value.trim() !== '') return value.trim()
  }
  return undefined
}

/**
 * Verify a GitHub-style `X-Hub-Signature-256: sha256=<hex>` HMAC over the raw body.
 * @returns false when the header is missing, malformed, or wrong.
 */
export function verifyHmacSha256(secret: string, rawBody: Uint8Array, signatureHeader: string | undefined): boolean {
  if (signatureHeader === undefined) return false
  const match = /^sha256=([0-9a-fA-F]{64})$/.exec(signatureHeader.trim())
  if (match === null) return false
  const expected = createHmac('sha256', secret).update(rawBody).digest()
  const given = Buffer.from(match[1] ?? '', 'hex')
  return given.length === expected.length && timingSafeEqual(given, expected)
}

/** Header names carrying a sender-chosen idempotency key, in priority order. */
export const IDEMPOTENCY_HEADERS = ['idempotency-key', 'x-github-delivery'] as const

/** The idempotency key of a request: `Idempotency-Key`, then `X-GitHub-Delivery`; null when absent. */
export function idempotencyKey(headers: WebhookHeaders): string | null {
  for (const name of IDEMPOTENCY_HEADERS) {
    const value = header(headers, name)
    if (value !== undefined) return value.slice(0, 256)
  }
  return null
}

/** Header names that name the event, in inference order (before payload fields). */
export const EVENT_HEADERS = ['x-github-event', 'x-gitlab-event', 'x-gitea-event', 'x-event-type'] as const

function stringField(value: unknown, key: string): string | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const field = (value as Record<string, unknown>)[key]
  return typeof field === 'string' && field !== '' ? field : undefined
}

/**
 * Infer `{ event, action }` of a delivery.
 *
 * Event order: `X-GitHub-Event` → `X-Gitlab-Event` → `X-Gitea-Event` →
 * `X-Event-Type` header → payload `event` → payload `type` → `"webhook"`.
 * Action order: payload `action` → payload `object_attributes.action` → null.
 */
export function inferEvent(headers: WebhookHeaders, payload: unknown): { event: string; action: string | null } {
  let event: string | undefined
  for (const name of EVENT_HEADERS) {
    event = header(headers, name)
    if (event !== undefined) break
  }
  event ??= stringField(payload, 'event') ?? stringField(payload, 'type') ?? 'webhook'
  const attributes = payload !== null && typeof payload === 'object' && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)['object_attributes']
    : undefined
  const action = stringField(payload, 'action') ?? stringField(attributes, 'action') ?? null
  return { event, action }
}

/**
 * Whether a trigger's filters accept an event. Empty filters accept all; a row
 * matches when its event equals and (its actions are empty or include the action).
 */
export function filtersMatch(filters: WebhookTrigger['filters'], event: string, action: string | null): boolean {
  if (filters.length === 0) return true
  return filters.some(row => row.event === event
    && (row.actions.length === 0 || (action !== null && row.actions.includes(action))))
}
