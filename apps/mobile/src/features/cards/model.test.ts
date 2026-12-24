import { cards } from '@buraco/shared'
import { describe, expect, it } from 'vitest'
import {
  handStart,
  newestSince,
  arrivedCards,
  couldBecomeMeld,
  stageProblem,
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
  const base = { w: 48, h: 67 }
  const rows = (fit: { w: number; h: number; reveal: number; dir: string }, n: number, cards: number, width: number) => {
    const bw = (fit.dir === 'across' ? fit.w + fit.reveal * (cards - 1) : fit.w) + 7
    const bh = (fit.dir === 'down' ? fit.h + fit.reveal * (cards - 1) : fit.h) + 7
    const perRow = Math.max(1, Math.floor((width + 6) / (bw + 6)))
    const r = Math.ceil(n / perRow)
    return r * bh + (r - 1) * 6
  }
  it('grows the cards when there is room', () => {
    expect(meldFit([{ n: 3, tag: false }], 340, 300, base).w).toBeGreaterThan(48)
  })
  it('shrinks so eight combinations fit without scrolling', () => {
    const fit = meldFit(
      Array.from({ length: 8 }, () => ({ n: 4, tag: false })),
      330,
      180,
      base,
    )
    expect(rows(fit, 8, 4, 330)).toBeLessThanOrEqual(180)
  })
  it('keeps columns whenever they fit, even in a wide, short space', () => {
    const fit = meldFit(
      Array.from({ length: 4 }, () => ({ n: 5, tag: false })),
      800,
      110,
      base,
    )
    expect(fit.dir).toBe('down')
    expect(rows(fit, 4, 5, 800)).toBeLessThanOrEqual(110)
  })

  it('lays cards across only when columns cannot fit', () => {
    const fit = meldFit(
      Array.from({ length: 4 }, () => ({ n: 5, tag: false })),
      800,
      60,
      base,
    )
    expect(fit.dir).toBe('across')
    expect(rows(fit, 4, 5, 800)).toBeLessThanOrEqual(60)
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
  it('marks nothing when there was no hand before, and the whole morto when it arrives', () => {
    expect(arrivedCards([], [1, 2, 3])).toEqual([])
    expect(
      arrivedCards(
        [1],
        Array.from({ length: 12 }, (_, i) => i + 1),
      ),
    ).toHaveLength(11)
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

describe('couldBecomeMeld', () => {
  it('accepts cards that can still grow into a set or a run', () => {
    expect(couldBecomeMeld([c(7, 'H')])).toBe(true)
    expect(couldBecomeMeld([c(7, 'H'), c(7, 'S')])).toBe(true)
    expect(couldBecomeMeld([c(5, 'H'), c(9, 'H')])).toBe(true)
    expect(couldBecomeMeld([c(5, 'H'), c(2, 'C')])).toBe(true)
  })
  it('refuses cards that never can', () => {
    expect(couldBecomeMeld([c(5, 'H'), c(9, 'S')])).toBe(false)
    expect(couldBecomeMeld([c(7, 'H'), c(2, 'C'), c(2, 'S')])).toBe(false)
  })
})

describe('stageProblem', () => {
  it('refuses a card that would break a combination on the table', () => {
    const melds: cards.TableMeld[] = [{ id: 1, team: 'A', kind: 'run', cards: [c(4, 'H'), c(5, 'H'), c(6, 'H')], dirtyLocked: false }]
    expect(stageProblem(melds, [{ meld: 1, cards: [c(9, 'S')] }], 1)).toBe('wont_fit')
    expect(stageProblem(melds, [{ meld: 1, cards: [c(7, 'H')] }], 1)).toBeNull()
  })
  it('refuses a new combination that can never be one', () => {
    expect(stageProblem([], [{ meld: 'new', cards: [c(5, 'H'), c(9, 'S')] }], 'new')).toBe('no_combination')
    expect(stageProblem([], [{ meld: 'new', cards: [c(5, 'H'), c(6, 'H')] }], 'new')).toBeNull()
  })
})

describe('handStart (replay: skip a hand)', () => {
  const frames = [1, 1, 1, 2, 2, 3].map((handNo) => ({ view: { handNo } }))
  it('forward goes to the first move of the next hand, or stays on the last frame', () => {
    expect(handStart(frames, 0, 1)).toBe(3)
    expect(handStart(frames, 4, 1)).toBe(5)
    expect(handStart(frames, 5, 1)).toBe(5)
  })
  it('back goes to the start of this hand, then of the one before', () => {
    expect(handStart(frames, 4, -1)).toBe(3)
    expect(handStart(frames, 3, -1)).toBe(0)
    expect(handStart(frames, 0, -1)).toBe(0)
  })
})

describe('screenshot notices', () => {
  const rows = [
    { id: 7, userId: 'b' },
    { id: 9, userId: 'a' },
    { id: 4, userId: 'c' },
  ]
  it('shows the newest notice that arrived after the table was opened, and nothing older', () => {
    expect(newestSince(rows, 4)).toEqual({ id: 9, userId: 'a' })
    expect(newestSince(rows, 9)).toBeNull()
    expect(newestSince([], 0)).toBeNull()
  })
})
