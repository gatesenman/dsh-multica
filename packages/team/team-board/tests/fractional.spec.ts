import { describe, expect, it } from 'vitest'
import { keyBetween, POSITION_RE } from '../src/index.ts'

describe('fractional positions', () => {
  it('produces keys strictly between bounds without trailing zeros', () => {
    expect(keyBetween(null, null)).toBe('V')
    const pairs: [string | null, string | null][] = [[null, 'V'], ['V', null], ['V', 'W'], ['A', 'A01'], ['z', null], ['1', '2'], [null, '01']]
    for (const [a, b] of pairs) {
      const key = keyBetween(a, b)
      expect(POSITION_RE.test(key), key).toBe(true)
      if (a !== null) expect(key > a, `${key} > ${a}`).toBe(true)
      if (b !== null) expect(key < b, `${key} < ${b}`).toBe(true)
    }
  })

  it('supports repeated insertion at the head, tail, and between neighbours', () => {
    let keys = [keyBetween(null, null)]
    for (let i = 0; i < 200; i++) keys = [keyBetween(null, keys[0]!), ...keys]
    for (let i = 0; i < 200; i++) keys = [...keys, keyBetween(keys.at(-1)!, null)]
    let low = keys[10]!
    const high = keys[11]!
    for (let i = 0; i < 100; i++) {
      const mid = keyBetween(low, high)
      expect(mid > low && mid < high).toBe(true)
      low = mid
    }
    expect([...keys].sort()).toEqual(keys)
  })

  it('rejects malformed or inverted bounds', () => {
    expect(() => keyBetween('B', 'A')).toThrow(RangeError)
    expect(() => keyBetween('A0', null)).toThrow(RangeError)
    expect(() => keyBetween('a-b', null)).toThrow(RangeError)
  })
})
