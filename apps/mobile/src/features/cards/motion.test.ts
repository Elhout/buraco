import { cards } from '@buraco/shared'
import { describe, expect, it } from 'vitest'
import { type TableMoment, FLY_MS, NO_MOTION, fanPoint, momentSettled, planMotion } from './motion'

/** A fixed random sequence, so every run plays the same game. */
const seeded = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 0xffffffff
}

const ME: cards.Seat = 0
const moment = (m: cards.Match, staged?: ReadonlySet<number>): TableMoment => ({
  view: cards.tableView(m),
  hands: { [ME]: m.hand.hands[ME]! },
  staged,
})
const names = (plan: { sounds: readonly { name: string }[] }): string[] => plan.sounds.map((s) => s.name)

describe('planMotion', () => {
  it('deals at the start of a hand: cards to every seat, the hand filling card by card', () => {
    const m = cards.newMatch(seeded(1))
    const plan = planMotion(null, moment(m), { me: ME })
    expect(plan.flights).toHaveLength(12)
    expect(new Set(plan.flights.map((f) => (f.to.at === 'seat' ? f.to.seat : -1)))).toEqual(new Set([0, 1, 2, 3]))
    expect(plan.flights.every((f) => f.from.at === 'stock' && f.card === null)).toBe(true)
    expect(names(plan)).toContain('deal')
    expect(plan.arrive.size).toBe(11)
  })

  it('shows nothing on the first look at a table already under way, and nothing when nothing moved', () => {
    let m = cards.newMatch(seeded(2))
    m = cards.botMatchStep(m)
    expect(planMotion(null, moment(m), { me: ME })).toBe(NO_MOTION)
    expect(planMotion(moment(m), moment(m), { me: ME })).toBe(NO_MOTION)
  })

  it('your draw: one card from the stock to your hand, turning face up, landing before it shows', () => {
    let m = cards.newMatch(seeded(3))
    while (m.hand.turn !== ME) m = cards.botMatchStep(m)
    const after = cards.matchStep(m, ME, { type: 'draw' })
    const plan = planMotion(moment(m), moment(after), { me: ME })
    const drawn = after.hand.hands[ME]!.find((id) => !m.hand.hands[ME]!.includes(id))!
    expect(plan.flights).toEqual([
      { from: { at: 'stock' }, to: { at: 'seat', seat: ME }, card: drawn, flip: true, delay: 0, duration: FLY_MS },
    ])
    expect(plan.arrive.get(drawn)).toBe(FLY_MS)
    expect(names(plan)).toEqual(['draw'])
  })

  it("another player's draw stays face down; their discard turns face up on the way to the pile", () => {
    let m = cards.newMatch(seeded(4))
    while (m.hand.turn === ME) m = cards.matchStep(m, ME, cards.botMove(m.hand, ME))
    const seat = m.hand.turn
    let before = m
    let after = cards.botMatchStep(m)
    while (after.lastMove?.type !== 'draw') {
      // Took the pile instead: play on until someone else draws.
      while (after.hand.turn === seat || after.hand.turn === ME)
        after = cards.matchStep(after, after.hand.turn, cards.botMove(after.hand, after.hand.turn))
      before = after
      after = cards.botMatchStep(after)
    }
    const who = after.lastMove.seat
    const draw = planMotion(moment(before), moment(after), { me: ME })
    expect(draw.flights).toEqual([
      { from: { at: 'stock' }, to: { at: 'seat', seat: who }, card: null, flip: false, delay: 0, duration: FLY_MS },
    ])
    expect(draw.arrive.size).toBe(0)

    let thrown = after
    let prev = after
    while (thrown.lastMove?.type !== 'discard') {
      prev = thrown
      thrown = cards.botMatchStep(thrown)
    }
    const plan = planMotion(moment(prev), moment(thrown), { me: ME })
    const card = thrown.lastMove.card
    expect(plan.flights).toEqual([{ from: { at: 'seat', seat: who }, to: { at: 'pile' }, card, flip: true, delay: 0, duration: FLY_MS }])
    expect(plan.arrive.get(card)).toBe(FLY_MS)
    expect(names(plan)).toContain('place')
  })

  it('a whole bot game: every move makes a short plan, takes sweep the pile, combinations fly to the table', () => {
    let m = cards.newMatch(seeded(5))
    const seen = new Set<string>()
    for (let i = 0; i < 4000 && !m.winner; i++) {
      const before = m
      m = m.hand.phase === 'over' ? cards.nextHand(m, seeded(100 + i)) : cards.botMatchStep(m)
      const plan = planMotion(moment(before), moment(m), { me: ME })
      for (const s of plan.sounds) seen.add(s.name)
      expect(plan.flights.length).toBeLessThanOrEqual(16)
      for (const f of plan.flights) expect(f.delay + f.duration).toBeLessThanOrEqual(1100)
      const last = m.lastMove
      if (last?.type === 'take' && before.hand.phase !== 'over') {
        expect(plan.flights.length).toBe(Math.min(8, last.count))
        expect(plan.flights.every((f) => f.from.at === 'pile' && f.card !== null && !f.flip)).toBe(true)
        if (last.seat === ME) expect(plan.arrive.size).toBe(last.count)
      }
      if (last?.type === 'play' && before.hand.phase !== 'over') {
        const toMeld = plan.flights.filter((f) => f.to.at === 'meld')
        expect(toMeld.length).toBe(Math.min(8, last.count))
        // Another player's cards turn face up; yours are already face up.
        expect(toMeld.every((f) => f.flip === (last.seat !== ME))).toBe(true)
        expect(plan.arrive.size).toBeGreaterThanOrEqual(last.count)
      }
      // Every flight for cards that then wait at their place lands no later than they show.
      for (const f of plan.flights)
        if (f.card !== null && plan.arrive.has(f.card)) expect(plan.arrive.get(f.card)).toBe(f.delay + f.duration)
    }
    expect(m.winner).not.toBeNull()
    for (const name of ['deal', 'draw', 'place', 'meld', 'take', 'morto', 'yourTurn', 'gameOver']) expect(seen).toContain(name)
    expect(seen.has('buracoClean') || seen.has('buracoDirty')).toBe(true)
    expect(seen.has('handWon') || seen.has('handLost')).toBe(true)
  })

  it('your own planned cards already lie on the table: they do not fly again when played', () => {
    let m = cards.newMatch(seeded(6))
    // Play on until the bot, sitting in your seat, lays cards down.
    let before = m
    for (let i = 0; i < 4000; i++) {
      before = m
      if (m.hand.phase === 'over') m = cards.nextHand(m, seeded(i))
      else m = cards.botMatchStep(m)
      if (m.lastMove?.seat === ME && m.lastMove.type === 'play' && before.hand.phase !== 'over') break
    }
    expect(m.lastMove?.type).toBe('play')
    const played = before.hand.hands[ME]!.filter((id) => !m.hand.hands[ME]!.includes(id))
    const flown = planMotion(moment(before), moment(m), { me: ME })
    expect(flown.flights.filter((f) => f.to.at === 'meld').length).toBeGreaterThan(0)
    const staged = planMotion(moment(before, new Set(played)), moment(m), { me: ME })
    expect(staged.flights.filter((f) => f.to.at === 'meld')).toHaveLength(0)
    expect(played.some((id) => staged.arrive.has(id))).toBe(false)
    expect(names(staged)).toContain('meld')
  })

  it('"your turn" sounds once when the turn comes round, never for a watcher or a replay', () => {
    let m = cards.newMatch(seeded(7))
    while (m.hand.turn !== ME) m = cards.botMatchStep(m)
    m = cards.matchStep(m, ME, { type: 'draw' })
    m = cards.matchStep(m, ME, { type: 'discard', card: m.hand.hands[ME]![0]! })
    let before = m
    while (m.hand.turn !== ME || m.hand.phase !== 'draw') {
      before = m
      m = cards.botMatchStep(m)
    }
    expect(names(planMotion(moment(before), moment(m), { me: ME }))).toContain('yourTurn')
    expect(names(planMotion(moment(before), moment(m), { me: ME, watching: true }))).not.toContain('yourTurn')
    expect(names(planMotion(moment(before), moment(m), { me: null }))).not.toContain('yourTurn')
    // Drawing on your own turn is not a new turn.
    expect(names(planMotion(moment(m), moment(cards.matchStep(m, ME, { type: 'draw' })), { me: ME }))).not.toContain('yourTurn')
  })

  it("a replay shows every hand: any seat's drawn card is known and turns face up", () => {
    let m = cards.newMatch(seeded(8))
    const all = (x: cards.Match): TableMoment => ({
      view: cards.tableView(x),
      hands: { 0: x.hand.hands[0]!, 1: x.hand.hands[1]!, 2: x.hand.hands[2]!, 3: x.hand.hands[3]! },
    })
    expect(planMotion(null, all(m), { me: null }).arrive.size).toBe(44)
    let before = m
    do {
      before = m
      m = cards.botMatchStep(m)
    } while (m.lastMove?.type !== 'draw')
    const plan = planMotion(all(before), all(m), { me: null })
    expect(plan.flights).toHaveLength(1)
    expect(plan.flights[0]!.card).not.toBeNull()
    expect(plan.flights[0]!.flip).toBe(true)
  })
})

describe('momentSettled', () => {
  it('waits until the hand you hold matches the table', () => {
    const m = cards.newMatch(seeded(9))
    const view = cards.tableView(m)
    expect(momentSettled(view, ME, m.hand.hands[ME]!)).toBe(true)
    expect(momentSettled(view, ME, m.hand.hands[ME]!.slice(1))).toBe(false)
  })
})

describe('fanPoint', () => {
  it('finds a card in a one-row and a two-row fan', () => {
    expect(fanPoint({ step: 20, rows: [[0, 1, 2]] }, 1, 200, 60, 100, 10)).toEqual({ x: 70, y: 10 })
    expect(
      fanPoint(
        {
          step: 20,
          rows: [
            [0, 1],
            [2, 3],
          ],
        },
        3,
        200,
        60,
        100,
        10,
      ),
    ).toEqual({ x: 80, y: 110 })
  })
})
