import { cards } from '@buraco/shared'
import { describe, expect, it } from 'vitest'
import {
  type PracticeMatch,
  botStep,
  displayOrder,
  matchWinner,
  newMatch,
  nextHand,
  sortHand,
  stage,
  stagedPlayValid,
  step,
} from './practice'

const c = (rank: number, suit: cards.Suit, deck: 0 | 1 = 0) => cards.cardId(rank, suit, deck)

describe('practice match', () => {
  it('you play first, holding 11 cards', () => {
    const m = newMatch(cards.seededRandom(3))
    expect(m.hand.turn).toBe(0)
    expect(m.hand.hands[0]).toHaveLength(11)
    expect(m.totals).toEqual({ A: 0, B: 0 })
  })

  it('four computer players finish hands, adding up the totals with the 75 points rule', () => {
    let m: PracticeMatch = newMatch(cards.seededRandom(11))
    const random = cards.seededRandom(12)
    for (let hand = 0; hand < 6 && !m.winner; hand++) {
      let guard = 0
      while (m.hand.phase !== 'over') {
        m = botStep(m)
        if (++guard > 5000) throw new Error('hand did not end')
      }
      const r = m.results[m.results.length - 1]!
      expect(r.score.A.total + r.minimumPenalty.A).toBeLessThanOrEqual(r.score.A.total)
      m = m.winner ? m : nextHand(m, random)
    }
    const sum = (t: 'A' | 'B') => m.results.reduce((s, r) => s + r.score[t].total + r.minimumPenalty[t], 0)
    expect(m.totals).toEqual({ A: sum('A'), B: sum('B') })
  })

  it('refuses a move out of turn', () => {
    const m = newMatch(cards.seededRandom(3))
    expect(() => step(m, 1, { type: 'draw' })).toThrow(cards.CardMoveError)
  })

  it('the dealer moves round each hand', () => {
    const m = newMatch(cards.seededRandom(3))
    expect(nextHand(m, cards.seededRandom(4)).dealer).toBe(0)
  })
})

describe('matchWinner', () => {
  it('needs the target and a lead', () => {
    expect(matchWinner({ A: 1990, B: 1500 })).toBeNull()
    expect(matchWinner({ A: 2010, B: 2100 })).toBe('B')
    expect(matchWinner({ A: 2100, B: 2100 })).toBeNull()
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

  it('checks a planned combination on its own', () => {
    const hand = newMatch(cards.seededRandom(3)).hand
    expect(stagedPlayValid(hand, { meld: 'new', cards: [c(5, 'H'), c(6, 'H'), c(7, 'H')] })).toBe(true)
    expect(stagedPlayValid(hand, { meld: 'new', cards: [c(5, 'H'), c(6, 'S'), c(7, 'H')] })).toBe(false)
    expect(stagedPlayValid(hand, { meld: 99, cards: [c(5, 'H')] })).toBe(false)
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
