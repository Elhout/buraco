import { cards } from '@buraco/shared'
import { describe, expect, it } from 'vitest'
import {
  arrivedCards,
  pileSpread,
  customOrder,
  secondsLeft,
  displayOrder,
  fanLayout,
  fanSlot,
  meldFit,
  moveCards,
  outcomeOf,
  relativeSeat,
  sortHand,
  stage,
  stagedPlayValid,
} from './model'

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

describe('hand order', () => {
  it('keeps your order and adds new cards at the end', () => {
    expect(customOrder([5, 3, 9], [9, 3, 7])).toEqual([3, 9, 7])
  })
  it('moves a card right, after the target', () => {
    expect(moveCards([1, 2, 3, 4], [1], 2)).toEqual([2, 3, 1, 4])
  })
  it('moves a card left, before the target', () => {
    expect(moveCards([1, 2, 3, 4], [4], 1)).toEqual([1, 4, 2, 3])
  })
  it('moves several cards together', () => {
    expect(moveCards([1, 2, 3, 4, 5], [1, 2], 4)).toEqual([3, 4, 5, 1, 2])
  })
  it('does nothing when dropped on itself', () => {
    expect(moveCards([1, 2, 3], [2], 1)).toEqual([1, 2, 3])
  })
  it('finds the card under a point of the fan', () => {
    // 4 cards of width 50 in a 300-wide fan: step 33, starting at 50.5
    expect(fanSlot(4, 300, 50, 80, 10, 60, 40)).toBe(0)
    expect(fanSlot(4, 300, 50, 80, 10, 175, 40)).toBe(2)
    expect(fanSlot(4, 300, 50, 80, 10, 999, 40)).toBe(3)
  })
})

describe('meldFit', () => {
  const base = { w: 42, h: 59, reveal: 17 }
  it('keeps full size when there is room', () => {
    expect(meldFit([{ n: 3, tag: false }], 340, 200, base)).toEqual(base)
  })
  it('shrinks so eight combinations fit without scrolling', () => {
    const boxes = Array.from({ length: 8 }, () => ({ n: 4, tag: false }))
    const fit = meldFit(boxes, 330, 180, base)
    expect(fit.w).toBeLessThan(42)
    const perRow = Math.floor((330 + 6) / (fit.w + 7 + 6))
    const rows = Math.ceil(8 / perRow)
    expect(rows * (fit.h + fit.reveal * 3 + 7) + (rows - 1) * 6).toBeLessThanOrEqual(180)
  })
})

describe('turn timer and new cards', () => {
  it('counts whole seconds down to zero', () => {
    const d = '2026-12-22T20:00:30.000Z'
    expect(secondsLeft(d, Date.parse('2026-12-22T20:00:00Z'))).toBe(30)
    expect(secondsLeft(d, Date.parse('2026-12-22T20:00:29.5Z'))).toBe(1)
    expect(secondsLeft(d, Date.parse('2026-12-22T20:01:00Z'))).toBe(0)
  })
  it('finds the card you just drew', () => {
    expect(arrivedCards([1, 2, 3], [3, 9, 1, 2])).toEqual([9])
  })
  it('marks nothing for a fresh deal or the morto', () => {
    expect(arrivedCards([], [1, 2, 3])).toEqual([])
    expect(
      arrivedCards(
        [1],
        Array.from({ length: 12 }, (_, i) => i + 1),
      ),
    ).toEqual([])
  })
})

describe('pileSpread', () => {
  it('shows every card when they fit', () => {
    expect(pileSpread(6, 200, 56)).toEqual({ step: 22, shown: 6 })
    expect(pileSpread(12, 200, 56).shown).toBe(12)
  })
  it('shows the newest cards that fit when the pile is long', () => {
    expect(pileSpread(40, 200, 56)).toEqual({ step: 9, shown: 17 })
  })
  it('handles an empty or single-card pile', () => {
    expect(pileSpread(0, 200, 56)).toEqual({ step: 0, shown: 0 })
    expect(pileSpread(1, 200, 56)).toEqual({ step: 0, shown: 1 })
  })
})
