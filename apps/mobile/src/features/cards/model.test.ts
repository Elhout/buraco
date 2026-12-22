import { cards } from '@buraco/shared'
import { describe, expect, it } from 'vitest'
import { displayOrder, fanLayout, outcomeOf, relativeSeat, sortHand, stage, stagedPlayValid } from './model'

const c = (rank: number, suit: cards.Suit, deck: 0 | 1 = 0) => cards.cardId(rank, suit, deck)

describe('seats', () => {
  it('left, partner and right as seen from your seat', () => {
    expect([1, 2, 3].map((o) => relativeSeat(0, o as 1 | 2 | 3))).toEqual([1, 2, 3])
    expect([1, 2, 3].map((o) => relativeSeat(3, o as 1 | 2 | 3))).toEqual([0, 1, 2])
  })
})

describe('hand display and planning', () => {
  it('sorts by suit then rank (aces high), 2s last; or by rank', () => {
    const hand = [c(2, 'S'), c(1, 'H'), c(5, 'H'), c(13, 'S'), c(5, 'S')]
    expect(sortHand(hand, 'suit')).toEqual([c(5, 'S'), c(13, 'S'), c(5, 'H'), c(1, 'H'), c(2, 'S')])
    expect(sortHand(hand, 'rank')).toEqual([c(5, 'S'), c(5, 'H'), c(13, 'S'), c(1, 'H'), c(2, 'S')])
  })

  it('plans new combinations and additions, merging additions to the same combination', () => {
    let s = stage([], 'new', [c(5, 'H'), c(6, 'H'), c(7, 'H')])
    s = stage(s, 4, [c(9, 'S')])
    s = stage(s, 4, [c(10, 'S')])
    expect(s).toEqual([
      { meld: 'new', cards: [c(5, 'H'), c(6, 'H'), c(7, 'H')] },
      { meld: 4, cards: [c(9, 'S'), c(10, 'S')] },
    ])
    expect(stage(s, 'new', [])).toBe(s)
  })

  it('adds to a combination still being built, and moves a card that was planned elsewhere', () => {
    let s = stage([], 'new', [c(5, 'H'), c(6, 'H')])
    s = stage(s, { planned: 0 }, [c(7, 'H')])
    expect(s).toEqual([{ meld: 'new', cards: [c(5, 'H'), c(6, 'H'), c(7, 'H')] }])
    s = stage(s, 4, [c(7, 'H')])
    expect(s).toEqual([
      { meld: 'new', cards: [c(5, 'H'), c(6, 'H')] },
      { meld: 4, cards: [c(7, 'H')] },
    ])
    expect(stage(s, { planned: 1 }, [c(9, 'S')])).toBe(s) // not a new combination
  })

  it('checks a planned combination on its own', () => {
    const melds: cards.TableMeld[] = [{ id: 4, team: 'A', kind: 'run', cards: [c(6, 'S'), c(7, 'S'), c(8, 'S')], dirtyLocked: false }]
    expect(stagedPlayValid(melds, { meld: 'new', cards: [c(5, 'H'), c(6, 'H'), c(7, 'H')] })).toBe(true)
    expect(stagedPlayValid(melds, { meld: 'new', cards: [c(5, 'H'), c(6, 'S'), c(7, 'H')] })).toBe(false)
    expect(stagedPlayValid(melds, { meld: 4, cards: [c(9, 'S')] })).toBe(true)
    expect(stagedPlayValid(melds, { meld: 99, cards: [c(5, 'H')] })).toBe(false)
  })
})

describe('displayOrder', () => {
  it('shows runs in order with the wild in its place, aces low or high', () => {
    expect(displayOrder([c(7, 'H'), c(5, 'H'), c(2, 'S')], 'run')).toEqual([c(5, 'H'), c(2, 'S'), c(7, 'H')])
    expect(displayOrder([c(1, 'H'), c(13, 'H'), c(12, 'H')], 'run')).toEqual([c(12, 'H'), c(13, 'H'), c(1, 'H')])
    expect(displayOrder([c(3, 'H'), c(1, 'H'), c(2, 'H')], 'run')).toEqual([c(1, 'H'), c(2, 'H'), c(3, 'H')])
    expect(displayOrder([c(5, 'H'), c(6, 'H'), c(2, 'C')], 'run')).toEqual([c(5, 'H'), c(6, 'H'), c(2, 'C')])
    expect(displayOrder([c(7, 'C'), c(2, 'S'), c(7, 'D')], 'set')).toEqual([c(7, 'C'), c(2, 'S'), c(7, 'D')])
  })
})

describe('outcomeOf', () => {
  it('passes rule errors through, and turns everything else into a retry or a failure', () => {
    expect(outcomeOf('need_buraco')).toBe('need_buraco')
    expect(outcomeOf('conflict')).toBe('conflict')
    expect(outcomeOf('table_closed')).toBe('conflict')
    expect(outcomeOf('unauthorized')).toBe('failed')
    expect(outcomeOf(null)).toBe('failed')
  })
})

describe('fanLayout', () => {
  it('fans a normal hand in one row and splits a big one in two', () => {
    const one = fanLayout(11, 358, 50)
    expect(one.rows).toHaveLength(1)
    expect(one.step).toBeCloseTo(30.8, 1)
    expect(fanLayout(3, 358, 50).step).toBe(33) // never wider than two thirds of a card
    const big = fanLayout(30, 358, 50)
    expect(big.rows.map((r) => r.length)).toEqual([15, 15])
    expect(big.step).toBeGreaterThanOrEqual(17)
  })
})
