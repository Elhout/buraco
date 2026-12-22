import { describe, expect, it } from 'vitest'
import { seededRandom } from './cards'
import { type HandState, type Seat, applyMove, cardsAccountedFor, deal } from './engine'
import { analyzeMeld } from './melds'
import { botMove } from './bot'
import { scoreHand } from './score'

/** Plays a whole hand with four bots. */
function playHand(seed: number): { final: HandState; moves: number } {
  let s = deal(seededRandom(seed), (seed % 4) as Seat)
  let moves = 0
  while (s.phase !== 'over') {
    s = applyMove(s, s.turn, botMove(s, s.turn))
    moves++
    if (moves > 5000) throw new Error(`hand ${seed} did not finish`)
    if (!cardsAccountedFor(s)) throw new Error(`hand ${seed}: cards lost at move ${moves}`)
  }
  return { final: s, moves }
}

describe('bot-vs-bot simulation', () => {
  it('300 hands: every hand ends, no card is ever lost, every combination stays legal, scores add up', () => {
    const ends = { closed: 0, stock_out: 0, buraco_of_twos: 0 }
    for (let seed = 1; seed <= 300; seed++) {
      const { final } = playHand(seed)
      ends[final.end!.reason]++
      for (const m of final.melds) expect(analyzeMeld(m.cards, m.kind), `hand ${seed}`).not.toBeNull()
      const score = scoreHand(final)
      for (const t of ['A', 'B'] as const) {
        const x = score[t]
        expect(x.total).toBe(x.melded + x.buracoBonus + x.closing + x.noMorto + x.inHand)
      }
    }
    // The bots are simple, but hands still get closed, mortos taken, and stock run out.
    expect(ends.closed).toBeGreaterThan(0)
  }, 60_000)
})
