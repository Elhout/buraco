import { describe, expect, it } from 'vitest'
import { type Suit, cardId, cardOf, cardPoints } from './cards'
import { analyzeMeld } from './melds'

const c = (rank: number, suit: Suit, deck: 0 | 1 = 0) => cardId(rank, suit, deck)

describe('cards', () => {
  it('encodes 104 cards, two of each', () => {
    expect(cardOf(c(13, 'C', 1))).toEqual({ id: 103, suit: 'C', rank: 13 })
    expect(cardOf(c(1, 'S'))).toEqual({ id: 0, suit: 'S', rank: 1 })
    expect(() => cardOf(104)).toThrow()
  })

  it('values: A 15, 2 and 8–K 10, 3–7 5', () => {
    expect([1, 2, 3, 7, 8, 13].map(cardPoints)).toEqual([15, 10, 5, 5, 10, 10])
  })
})

describe('runs', () => {
  it('3+ cards of one suit in order', () => {
    expect(analyzeMeld([c(5, 'H'), c(6, 'H'), c(7, 'H')])).toMatchObject({ kind: 'run', suit: 'H', wild: null, low: 5, high: 7 })
    expect(analyzeMeld([c(5, 'H'), c(6, 'H')])).toBeNull()
    expect(analyzeMeld([c(5, 'H'), c(6, 'S'), c(7, 'H')])).toBeNull()
    expect(analyzeMeld([c(5, 'H'), c(7, 'H'), c(9, 'H')])).toBeNull()
  })

  it('ace low or high, never wrap-around; two aces close both ends', () => {
    expect(analyzeMeld([c(1, 'S'), c(3, 'S'), c(4, 'S'), c(2, 'S')])).toMatchObject({ low: 1, high: 4, wild: null })
    expect(analyzeMeld([c(12, 'S'), c(13, 'S'), c(1, 'S')])).toMatchObject({ low: 12, high: 14 })
    expect(analyzeMeld([c(13, 'S'), c(1, 'S'), c(2, 'S'), c(3, 'S')])).toBeNull()
    // K A 2 is still legal: the 2 plays wild as the queen.
    expect(analyzeMeld([c(13, 'S'), c(1, 'S'), c(2, 'S')])).toMatchObject({ wild: c(2, 'S'), low: 12, high: 14 })
    const all = [1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map((r) => c(r, 'D'))
    expect(analyzeMeld([...all, c(2, 'D'), c(1, 'D', 1)])).toMatchObject({ low: 1, high: 14, wild: null })
  })

  it('one wild 2 fills a gap or extends an end', () => {
    expect(analyzeMeld([c(5, 'H'), c(2, 'C'), c(7, 'H')])).toMatchObject({ wild: c(2, 'C'), low: 5, high: 7 })
    expect(analyzeMeld([c(5, 'H'), c(6, 'H'), c(2, 'C')])).toMatchObject({ wild: c(2, 'C'), low: 5, high: 7 })
    expect(analyzeMeld([c(12, 'H'), c(13, 'H'), c(1, 'H'), c(2, 'C')])).toMatchObject({ low: 11, high: 14 })
    expect(analyzeMeld([c(5, 'H'), c(2, 'C'), c(2, 'S')])).toBeNull()
    expect(analyzeMeld([c(5, 'H'), c(2, 'C'), c(8, 'H')])).toBeNull()
  })

  it('a 2 of the suit in its own place is natural; another 2 may still be the wild', () => {
    expect(analyzeMeld([c(1, 'H'), c(2, 'H'), c(3, 'H')])).toMatchObject({ wild: null })
    expect(analyzeMeld([c(1, 'H'), c(2, 'H'), c(3, 'H'), c(2, 'S')])).toMatchObject({ wild: c(2, 'S'), low: 1, high: 4 })
    // 3 4 + 2♥: the 2♥ sits in its own place, so the run is clean.
    expect(analyzeMeld([c(3, 'H'), c(4, 'H'), c(2, 'H')])).toMatchObject({ wild: null, low: 2, high: 4 })
  })
})

describe('sets', () => {
  it('3+ of a rank, any suits, at most one wild 2', () => {
    expect(analyzeMeld([c(7, 'C'), c(7, 'D'), c(7, 'S')])).toMatchObject({ kind: 'set', rank: 7, wild: null })
    expect(analyzeMeld([c(7, 'C'), c(7, 'C', 1), c(2, 'S')])).toMatchObject({ kind: 'set', rank: 7, wild: c(2, 'S') })
    expect(analyzeMeld([c(7, 'C'), c(2, 'D'), c(2, 'S')])).toBeNull()
    expect(analyzeMeld([c(7, 'C'), c(8, 'D'), c(7, 'S')])).toBeNull()
  })

  it('a set of only 2s is natural', () => {
    expect(analyzeMeld([c(2, 'C'), c(2, 'D'), c(2, 'S')])).toMatchObject({ kind: 'set', rank: 2, wild: null })
  })

  it('keeps an existing kind', () => {
    expect(analyzeMeld([c(7, 'C'), c(7, 'D'), c(7, 'S')], 'run')).toBeNull()
    expect(analyzeMeld([c(5, 'H'), c(6, 'H'), c(7, 'H')], 'set')).toBeNull()
  })

  it('refuses the same card twice', () => {
    expect(analyzeMeld([c(7, 'C'), c(7, 'C'), c(7, 'S')])).toBeNull()
  })
})
