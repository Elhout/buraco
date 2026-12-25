import { describe, expect, it } from 'vitest'
import { seededRandom } from './cards'
import { type HandState, type Seat, applyMove, cardsAccountedFor, deal } from './engine'
import { analyzeMeld } from './melds'
import { basicBotMove, botMove } from './bot'
import { scoreHand } from './score'

const breathe = (): Promise<void> => new Promise((done) => setTimeout(done, 0))

interface Tally {
  moves: number
  ms: number
  /** Times a pile of one card, and of more, was there to take; and was taken. */
  one: number
  oneTaken: number
  more: number
  moreTaken: number
}

/** Plays a whole hand with four bots. */
function playHand(seed: number, tally: Tally): HandState {
  let s = deal(seededRandom(seed), (seed % 4) as Seat)
  let moves = 0
  while (s.phase !== 'over') {
    const started = performance.now()
    const move = botMove(s, s.turn)
    tally.ms += performance.now() - started
    if (s.phase === 'draw' && s.discard.length > 0) {
      if (s.discard.length === 1) tally.one++
      else tally.more++
      if (move.type === 'take') s.discard.length === 1 ? tally.oneTaken++ : tally.moreTaken++
    }
    s = applyMove(s, s.turn, move)
    moves++
    if (moves > 5000) throw new Error(`hand ${seed} did not finish`)
    if (!cardsAccountedFor(s)) throw new Error(`hand ${seed}: cards lost at move ${moves}`)
  }
  tally.moves += moves
  return s
}

describe('bot-vs-bot simulation', () => {
  const HANDS = 160
  const tally: Tally = { moves: 0, ms: 0, one: 0, oneTaken: 0, more: 0, moreTaken: 0 }
  const ends = { closed: 0, stock_out: 0, buraco_of_twos: 0 }
  let mortos = 0
  let buracos = 0

  it(`${HANDS} hands: every hand ends, no card is ever lost, every combination stays legal, scores add up`, async () => {
    for (let seed = 1; seed <= HANDS; seed++) {
      // Hand the test runner a moment now and then: a long synchronous run makes it time out.
      if (seed % 20 === 0) await breathe()
      const final = playHand(seed, tally)
      ends[final.end!.reason]++
      for (const m of final.melds) expect(analyzeMeld(m.cards, m.kind), `hand ${seed}`).not.toBeNull()
      const score = scoreHand(final)
      for (const t of ['A', 'B'] as const) {
        const x = score[t]
        expect(x.total).toBe(x.noBuraco ? -200 : x.melded + x.buracoBonus + x.closing + x.noMorto + x.inHand)
        if (final.mortoTaken[t]) mortos++
        if (x.buracoBonus > 0) buracos++
      }
    }
    // They go out when they can (several cards in one move), so most hands end with a closing.
    expect(ends.closed).toBeGreaterThan(ends.stock_out)
  }, 120_000)

  it('they make buracos and take their morto in most hands', () => {
    expect(buracos / (HANDS * 2)).toBeGreaterThan(0.8)
    expect(mortos / (HANDS * 2)).toBeGreaterThan(0.45)
  })

  it('they take the pile by the situation: one card sometimes, several cards mostly, neither always nor never', () => {
    const one = tally.oneTaken / tally.one
    const more = tally.moreTaken / tally.more
    expect(one).toBeGreaterThan(0.2)
    expect(one).toBeLessThan(0.8)
    expect(more).toBeGreaterThan(0.6)
    expect(more).toBeLessThan(0.98)
  })

  it('a move takes about a millisecond', () => {
    expect(tally.ms / tally.moves).toBeLessThan(5)
  })
})

describe('the computer players', () => {
  // One team plays the current way, the other the first, greedy way; then they swap seats.
  const duel = async (smart: 'A' | 'B', seeds: number): Promise<{ smart: number; basic: number }> => {
    const t = { smart: 0, basic: 0 }
    for (let seed = 1; seed <= seeds; seed++) {
      if (seed % 20 === 0) await breathe()
      let s = deal(seededRandom(seed), (seed % 4) as Seat)
      let moves = 0
      while (s.phase !== 'over') {
        const mine = (s.turn % 2 === 0 ? 'A' : 'B') === smart
        s = applyMove(s, s.turn, (mine ? botMove : basicBotMove)(s, s.turn))
        if (++moves > 5000) throw new Error(`hand ${seed} did not finish`)
      }
      const score = scoreHand(s)
      t.smart += score[smart].total
      t.basic += score[smart === 'A' ? 'B' : 'A'].total
    }
    return t
  }
  it('play clearly better than the first, greedy version, from either side of the table', async () => {
    for (const side of ['A', 'B'] as const) {
      const t = await duel(side, 100)
      expect(t.smart, `smart as ${side}: ${t.smart} vs ${t.basic}`).toBeGreaterThan(t.basic * 3)
    }
  }, 120_000)
})
