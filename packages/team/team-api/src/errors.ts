/** TeamError → HTTP status mapping and the JSON error envelope. */
import type { TeamError } from '@deepseek-ai/dsh-team-contracts'

/** Every `TeamError.code` and the HTTP status the REST surface answers with. */
export const TEAM_ERROR_STATUS: Readonly<Record<TeamError['code'], number>> = {
  invalid: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  unavailable: 503,
}

/** Error thrown inside the API layer itself; shares the TeamError shape so one mapper handles both. */
export class ApiError extends Error {
  constructor(readonly code: TeamError['code'], message: string) {
    super(message)
    this.name = 'TeamError'
  }
}

/**
 * Read the code of a thrown TeamError (from any service implementation, even a
 * second module copy) without relying on class identity.
 * @param error - anything thrown by a route handler.
 * @returns the code, or undefined for unexpected errors.
 */
export function teamErrorCode(error: unknown): TeamError['code'] | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const { name, code } = error as { name?: unknown; code?: unknown }
  if (name !== 'TeamError' || typeof code !== 'string') return undefined
  return Object.hasOwn(TEAM_ERROR_STATUS, code) ? code as TeamError['code'] : undefined
}
