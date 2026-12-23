import { describe, expect, it } from 'vitest'
import { seededRandom } from './cards'
import { type HandState, type Seat, applyMove, cardsAccountedFor, deal } from './engine'
import { analyzeMeld } from './melds'
import { basicBotMove, botMove } from './bot'
import { scoreHand } from './score'

const breathe = (): Promise<void> => new Promise((done) => setTimeout(done, 0))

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
  it('300 hands: every hand ends, no card is ever lost, every combination stays legal, scores add up', async () => {
    const ends = { closed: 0, stock_out: 0, buraco_of_twos: 0 }
    for (let seed = 1; seed <= 300; seed++) {
      // Hand the test runner a moment now and then: a long synchronous run makes it time out.
      if (seed % 20 === 0) await breathe()
      const { final } = playHand(seed)
      ends[final.end!.reason]++
      for (const m of final.melds) expect(analyzeMeld(m.cards, m.kind), `hand ${seed}`).not.toBeNull()
      const score = scoreHand(final)
      for (const t of ['A', 'B'] as const) {
        const x = score[t]
        expect(x.total).toBe(x.melded + x.buracoBonus + x.closing + x.noMorto + x.inHand)
      }
    }
    // They go out when they can (several cards in one move), so most hands end with a closing.
    expect(ends.closed).toBeGreaterThan(ends.stock_out)
  }, 60_000)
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
      const t = await duel(side, 200)
      expect(t.smart, `smart as ${side}: ${t.smart} vs ${t.basic}`).toBeGreaterThan(t.basic * 1.2)
    }
  }, 120_000)
})
