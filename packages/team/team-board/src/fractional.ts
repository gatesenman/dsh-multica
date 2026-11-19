/**
 * Fractional board positions. A position is a base-62 digit string read as a
 * fraction in [0, 1) (`'V'` ≈ 0.5); keys never end in `'0'`, so between any
 * two distinct keys another key always exists and inserting never renumbers
 * neighbours.
 * @module @deepseek-ai/dsh-team-board/src/fractional
 */

export const POSITION_DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const BASE = POSITION_DIGITS.length

/** Valid stored position: base-62 digits, not ending in `'0'`, ≤ 256 chars. */
export const POSITION_RE = /^[0-9A-Za-z]{0,255}[1-9A-Za-z]$/

/**
 * A key strictly between `a` and `b` in lexicographic (= numeric) order.
 * @param a - Lower bound, or null for the start of the column.
 * @param b - Upper bound, or null for the end of the column.
 * @returns the new key.
 * @throws {RangeError} when either bound is malformed or `a >= b`.
 */
export function keyBetween(a: string | null, b: string | null): string {
  if (a !== null && !POSITION_RE.test(a)) throw new RangeError(`invalid position '${a}'`)
  if (b !== null && !POSITION_RE.test(b)) throw new RangeError(`invalid position '${b}'`)
  if (a !== null && b !== null && a >= b) throw new RangeError(`position '${a}' is not below '${b}'`)
  const low = a ?? ''
  let high: string | null = b
  let prefix = ''
  for (let i = 0; ; i++) {
    const lowDigit = i < low.length ? POSITION_DIGITS.indexOf(low.charAt(i)) : 0
    const highDigit = high === null ? BASE : i < high.length ? POSITION_DIGITS.indexOf(high.charAt(i)) : 0
    if (lowDigit === highDigit) {
      prefix += POSITION_DIGITS[lowDigit]
      continue
    }
    const mid = Math.floor((lowDigit + highDigit) / 2)
    if (mid > lowDigit) return prefix + POSITION_DIGITS[mid]
    // Adjacent digits: keep the low digit and continue with no upper bound.
    prefix += POSITION_DIGITS[lowDigit]
    high = null
  }
}
