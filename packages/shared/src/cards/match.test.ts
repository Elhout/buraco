import { describe, expect, it } from 'vitest'
import { cardId, seededRandom } from './cards'
import { CardMoveError } from './engine'
import { type Match, botMatchStep, matchStep, matchWinner, newMatch, nextHand, parseMove, tableView } from './match'

const play = (m: Match): Match => {
  let guard = 0
  while (m.hand.phase !== 'over') {
    m = botMatchStep(m)
    if (++guard > 5000) throw new Error('hand did not end')
  }
  return m
}

describe('match', () => {
  it('seat 0 plays first; hands add up with the 75 points rule; the deal passes on', () => {
    let m = newMatch(seededRandom(11))
    expect(m.hand.turn).toBe(0)
    const random = seededRandom(12)
    for (let i = 0; i < 6 && !m.winner; i++) {
      m = play(m)
      if (!m.winner) {
        const dealer = m.dealer
        m = nextHand(m, random)
        expect(m.dealer).toBe((dealer + 1) % 4)
      }
    }
    const sum = (t: 'A' | 'B') => m.results.reduce((s, r) => s + r.score[t].total + r.minimumPenalty[t], 0)
    expect(m.totals).toEqual({ A: sum('A'), B: sum('B') })
  })

  it('no next hand while one is being played, nor after the winner', () => {
    const m = newMatch(seededRandom(3))
    expect(() => nextHand(m, seededRandom(1))).toThrow(CardMoveError)
    const won = { ...play(m), winner: 'A' as const }
    expect(() => nextHand(won, seededRandom(1))).toThrow(CardMoveError)
    expect(() => matchStep(won, 0, { type: 'draw' })).toThrow(CardMoveError)
  })

  it('needs the target and a lead to win', () => {
    expect(matchWinner({ A: 1990, B: 1500 })).toBeNull()
    expect(matchWinner({ A: 2010, B: 2100 })).toBe('B')
    expect(matchWinner({ A: 2100, B: 2100 })).toBeNull()
  })

  it('tells the table what happened without showing a drawn card', () => {
    const m = newMatch(seededRandom(3))
    const drew = matchStep(m, 0, { type: 'draw' })
    expect(drew.lastMove).toEqual({ seat: 0, type: 'draw' })
    const card = drew.hand.hands[0]![0]!
    expect(matchStep(drew, 0, { type: 'discard', card }).lastMove).toEqual({ seat: 0, type: 'discard', card })
  })
})

describe('tableView', () => {
  it('shows counts, never the cards in hands, the stock or the mortos', () => {
    const m = newMatch(seededRandom(5))
    const v = tableView(m)
    expect(v).toMatchObject({ handNo: 1, stockCount: 37, handCounts: [11, 11, 11, 11], mortos: [true, true], discard: m.hand.discard })
    const text = JSON.stringify(v)
    expect(text).not.toContain('"hands"')
    expect(text).not.toContain('"stock"')
    expect(Object.keys(v)).not.toContain('hand')
  })
})

describe('parseMove', () => {
  it('accepts well-formed moves and drops anything extra', () => {
    expect(parseMove({ type: 'draw', card: 3 })).toEqual({ type: 'draw' })
    expect(parseMove({ type: 'discard', card: 5 })).toEqual({ type: 'discard', card: 5 })
    const cards = [cardId(5, 'H'), cardId(6, 'H'), cardId(7, 'H')]
    expect(
      parseMove({
        type: 'play',
        plays: [
          { meld: 'new', cards },
          { meld: 2, cards: [1] },
        ],
      }),
    ).toEqual({
      type: 'play',
      plays: [
        { meld: 'new', cards },
        { meld: 2, cards: [1] },
      ],
    })
  })

  it('refuses malformed moves', () => {
    for (const bad of [
      null,
      'draw',
      { type: 'cheat' },
      { type: 'discard', card: 104 },
      { type: 'discard', card: '5' },
      { type: 'play', plays: [] },
      { type: 'play', plays: [{ meld: 'new', cards: [] }] },
      { type: 'play', plays: [{ meld: 'new', cards: [1, 1, 2] }] },
      { type: 'play', plays: [{ meld: 0, cards: [1] }] },
      { type: 'play', plays: [{ meld: 1.5, cards: [1] }] },
    ]) {
      expect(parseMove(bad), JSON.stringify(bad)).toBeNull()
    }
  })
})
