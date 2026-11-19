/**
 * Frame codec for the host⇄daemon protocol in `@deepseek-ai/dsh-team-contracts`
 * (`runtime.ts`). Frames are JSON objects without the `jsonrpc` field:
 * requests `{ id, method, params }`, responses `{ id, result }` or
 * `{ id, error: { code, message } }`, and host notifications `{ method, params }`.
 * Both the Host gateway and the daemon client parse through this module so the
 * two sides validate one wire shape.
 * @module @deepseek-ai/dsh-team-runtime/wire
 */
import { z } from 'zod'
import {
  ClaimResult, DaemonNotification, DaemonRequest, RegisterResult, TeamError,
} from '@deepseek-ai/dsh-team-contracts'

/** Error codes a response frame may carry: every `TeamError` code plus `internal`. */
export const WIRE_ERROR_CODES = [
  'not_found', 'forbidden', 'unauthenticated', 'conflict', 'invalid', 'unavailable', 'rate_limited', 'internal',
] as const
export type WireErrorCode = typeof WIRE_ERROR_CODES[number]

const FrameId = z.union([z.number().int().nonnegative(), z.string().min(1).max(128)])
export type FrameId = z.infer<typeof FrameId>

/** One daemon → host request frame. */
export const RequestFrame = z.object({ id: FrameId, method: z.string().min(1), params: z.unknown() })
export type RequestFrame = z.infer<typeof RequestFrame>

/** One host → daemon response frame. */
export const ResponseFrame = z.union([
  z.object({ id: FrameId, result: z.unknown() }).strict(),
  z.object({ id: FrameId, error: z.object({ code: z.enum(WIRE_ERROR_CODES), message: z.string() }) }).strict(),
])
export type ResponseFrame = z.infer<typeof ResponseFrame>

/** Result payload of `handleDaemonRequest` for any method. */
export type DaemonResult = RegisterResult | ClaimResult | { ok: true }

/** Error raised on the daemon side for a response frame carrying `error`. */
export class DaemonWireError extends Error {
  constructor(readonly code: WireErrorCode, message: string) {
    super(message)
    this.name = 'DaemonWireError'
  }
}

/**
 * Validate one decoded request frame into a contract `DaemonRequest`.
 * @param frame - decoded JSON value from the transport.
 * @returns the correlated id and the validated request.
 * @throws {TeamError} `invalid` when the frame or its params fail the contract schema.
 */
export function parseRequestFrame(frame: unknown): { id: FrameId; request: DaemonRequest } {
  const envelope = RequestFrame.safeParse(frame)
  if (!envelope.success) throw new TeamError('invalid', `malformed daemon request frame: ${envelope.error.message}`)
  const request = DaemonRequest.safeParse({ method: envelope.data.method, params: envelope.data.params })
  if (!request.success) {
    throw new TeamError('invalid', `invalid daemon request ${JSON.stringify(envelope.data.method)}: ${request.error.message}`)
  }
  return { id: envelope.data.id, request: request.data }
}

/**
 * Validate a request body received over HTTP fallback (`POST /api/team/daemon/<method>`).
 * @param method - path segment naming the method.
 * @param params - decoded JSON body.
 */
export function parseHttpRequest(method: string, params: unknown): DaemonRequest {
  const request = DaemonRequest.safeParse({ method, params })
  if (!request.success) {
    throw new TeamError('invalid', `invalid daemon request ${JSON.stringify(method)}: ${request.error.message}`)
  }
  return request.data
}

/** Map any thrown value to a response error payload without leaking stacks. */
export function errorPayload(error: unknown): { code: WireErrorCode; message: string } {
  if (error instanceof TeamError) return { code: error.code, message: error.message }
  if (error instanceof DaemonWireError) return { code: error.code, message: error.message }
  return { code: 'internal', message: error instanceof Error ? error.message : String(error) }
}

/** HTTP status for a wire error code (matches the team API mapping). */
export function httpStatusOf(code: WireErrorCode): number {
  switch (code) {
    case 'not_found': return 404
    case 'forbidden': return 403
    case 'unauthenticated': return 401
    case 'conflict': return 409
    case 'invalid': return 400
    case 'unavailable': return 503
    case 'rate_limited': return 429
    case 'internal': return 500
  }
}

/**
 * Validate a response result for the method that produced it.
 * @param method - request method.
 * @param result - decoded `result` field.
 */
export function parseResult(method: DaemonRequest['method'], result: unknown): DaemonResult {
  switch (method) {
    case 'register': return RegisterResult.parse(result)
    case 'claim': return ClaimResult.parse(result)
    default: return z.object({ ok: z.literal(true) }).parse(result) as { ok: true }
  }
}

/**
 * Validate one decoded host → daemon frame: a response or a notification.
 * @param frame - decoded JSON value.
 */
export function parseHostFrame(frame: unknown):
  | { readonly kind: 'response'; readonly frame: ResponseFrame }
  | { readonly kind: 'notification'; readonly notification: DaemonNotification } {
  if (frame !== null && typeof frame === 'object' && 'id' in frame) {
    return { kind: 'response', frame: ResponseFrame.parse(frame) }
  }
  return { kind: 'notification', notification: DaemonNotification.parse(frame) }
}
