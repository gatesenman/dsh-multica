/**
 * Token and password primitives. Secrets are random 32-byte values rendered
 * base64url behind a readable family prefix; storage keeps only their SHA-256
 * hash. Passwords use scrypt with a per-user salt.
 * @module @deepseek-ai/dsh-team-auth/src/crypto
 */

import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import type { TeamTokenKind } from './types.ts'

const PREFIX: Readonly<Record<TeamTokenKind | 'magic', string>> = {
  session: 'dshs_',
  pat: 'dshp_',
  daemon: 'dshd_',
  run: 'dshr_',
  magic: 'dshm_',
}

/**
 * Generate a new opaque secret for one token family.
 * @param kind - Token family (decides only the human-readable prefix).
 * @returns the secret to hand out once.
 */
export function newSecret(kind: TeamTokenKind | 'magic'): string {
  return PREFIX[kind] + randomBytes(32).toString('base64url')
}

/**
 * Hash a secret for storage and lookup.
 * @param secret - The presented secret.
 * @returns lowercase hex SHA-256.
 */
export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex')
}

const SCRYPT_KEYLEN = 32

function scryptAsync(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, SCRYPT_KEYLEN, { N: 16384, r: 8, p: 1 }, (error, key) => {
      if (error) reject(error)
      else resolve(key)
    })
  })
}

/**
 * Hash a password as `scrypt$<salt>$<key>` (base64url parts).
 * @param password - Plain password.
 * @returns the encoded hash.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await scryptAsync(password, salt)
  return `scrypt$${salt.toString('base64url')}$${key.toString('base64url')}`
}

/**
 * Verify a password against an encoded hash in constant time.
 * @param password - Presented password.
 * @param encoded - Stored `scrypt$salt$key` value.
 * @returns whether the password matches.
 */
export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const [scheme, saltText, keyText] = encoded.split('$')
  if (scheme !== 'scrypt' || saltText === undefined || keyText === undefined) return false
  const expected = Buffer.from(keyText, 'base64url')
  const actual = await scryptAsync(password, Buffer.from(saltText, 'base64url'))
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

/**
 * Serialize async operations: each queued job starts after the previous one
 * settles, so read-check-write sequences (uniqueness, counters, last-owner
 * rules) never interleave.
 */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve()

  /**
   * Queue one job.
   * @param job - The operation to run exclusively.
   * @returns the job's result.
   */
  run<T>(job: () => Promise<T>): Promise<T> {
    const next = this.tail.then(job, job)
    this.tail = next.catch(() => {})
    return next
  }
}
