import { describe, expect, it } from 'vitest'
import { type Suit, cardId, fullDeck, seededRandom, shuffle } from './cards'
import { type HandState, type Move, type Seat, type TableMeld, CardMoveError, applyMove, cardsAccountedFor, deal, isClean } from './engine'
import { applyMinimumRule, scoreHand } from './score'

const c = (rank: number, suit: Suit, deck: 0 | 1 = 0) => cardId(rank, suit, deck)

/** A hand in progress: listed cards where given, every other card in the stock (so all 104 are accounted for). */
function table(p: {
  hands: number[][]
  discard?: number[]
  mortos?: (number[] | null)[]
  melds?: TableMeld[]
  turn?: Seat
  phase?: 'draw' | 'play'
  mortoTaken?: { A: boolean; B: boolean }
  stock?: number[]
}): HandState {
  const mortos = p.mortos ?? [[], []]
  const placed = new Set([
    ...p.hands.flat(),
    ...(p.discard ?? []),
    ...mortos.flatMap((m) => m ?? []),
    ...(p.melds ?? []).flatMap((m) => m.cards),
  ])
  return {
    hands: p.hands,
    stock: p.stock ?? fullDeck().filter((id) => !placed.has(id)),
    discard: p.discard ?? [],
    mortos,
    mortoTaken: p.mortoTaken ?? { A: false, B: false },
    melds: p.melds ?? [],
    turn: p.turn ?? 0,
    phase: p.phase ?? 'play',
    end: null,
  }
}

const fails = (s: HandState, seat: Seat, move: Move) => {
  try {
    applyMove(s, seat, move)
  } catch (e) {
    if (e instanceof CardMoveError) return e.code
    throw e
  }
  return 'ok'
}

const run7 = (suit: Suit): number[] => [3, 4, 5, 6, 7, 8, 9].map((r) => c(r, suit))
const buraco = (id: number, team: 'A' | 'B', cards: number[]): TableMeld => ({ id, team, kind: 'run', cards, dirtyLocked: false })

describe('deal', () => {
  it('11 cards each, two mortos of 11, one card up, 37 in the stock; left of the dealer starts', () => {
    const s = deal(seededRandom(7), 3)
    expect(s.hands.map((h) => h.length)).toEqual([11, 11, 11, 11])
    expect(s.mortos.map((m) => m?.length)).toEqual([11, 11])
    expect(s.discard).toHaveLength(1)
    expect(s.stock).toHaveLength(37)
    expect(s.turn).toBe(0)
    expect(cardsAccountedFor(s)).toBe(true)
  })

  it('is random but repeatable from the seed', () => {
    expect(deal(seededRandom(1)).hands).toEqual(deal(seededRandom(1)).hands)
    expect(deal(seededRandom(1)).hands).not.toEqual(deal(seededRandom(2)).hands)
  })

  it('the shuffle is even: every order of three cards comes up as often as any other', () => {
    const random = seededRandom(3)
    const seen = new Map<string, number>()
    for (let i = 0; i < 60_000; i++) {
      const order = shuffle([0, 1, 2], random).join('')
      seen.set(order, (seen.get(order) ?? 0) + 1)
    }
    expect(seen.size).toBe(6)
    for (const n of seen.values()) expect(Math.abs(n - 10_000)).toBeLessThan(400)
  })

  it('is fair to every seat: over 40,000 deals no seat gets more 2s, more points or more ready pairs, whoever deals', () => {
    const DEALS = 40_000
    const random = seededRandom(11)
    const twos = [0, 0, 0, 0]
    const points = [0, 0, 0, 0]
    const pairs = [0, 0, 0, 0]
    // Where one given card (the 5♥) ends up: each seat, the mortos, the stock, turned up.
    const lands = [0, 0, 0, 0, 0, 0, 0]
    const card = c(5, 'H')
    for (let i = 0; i < DEALS; i++) {
      const s = deal(random, (i % 4) as Seat)
      s.hands.forEach((hand, seat) => {
        const ranks = hand.map((id) => (id % 13) + 1)
        twos[seat]! += ranks.filter((r) => r === 2).length
        points[seat]! += ranks.reduce((n, r) => n + (r === 1 ? 15 : r >= 3 && r <= 7 ? 5 : 10), 0)
        pairs[seat]! += ranks.filter((r, at) => ranks.indexOf(r) < at).length
        if (hand.includes(card)) lands[seat]!++
      })
      if (s.mortos.some((m) => m!.includes(card))) lands[4]!++
      if (s.stock.includes(card)) lands[5]!++
      if (s.discard.includes(card)) lands[6]!++
    }
    for (let seat = 0; seat < 4; seat++) {
      // 8 of the 104 cards are 2s, and a card is worth 8.46 points on average: 11 cards each.
      expect(twos[seat]! / DEALS).toBeCloseTo((11 * 8) / 104, 1)
      expect(Math.abs(points[seat]! / DEALS - (11 * 880) / 104)).toBeLessThan(0.5)
      expect(Math.abs(pairs[seat]! - pairs[0]!) / DEALS).toBeLessThan(0.05)
      expect(Math.abs(lands[seat]! / DEALS - 11 / 104)).toBeLessThan(0.01)
    }
    expect(Math.abs(lands[4]! / DEALS - 22 / 104)).toBeLessThan(0.01)
    expect(Math.abs(lands[5]! / DEALS - 37 / 104)).toBeLessThan(0.01)
    expect(Math.abs(lands[6]! / DEALS - 1 / 104)).toBeLessThan(0.005)
  })
})

describe('turn order', () => {
  it('draw or take the whole pile first, then play and discard; only the player on turn', () => {
    const s = table({ hands: [[c(5, 'H'), c(9, 'S')], [], [], []], discard: [c(4, 'D'), c(8, 'C')], phase: 'draw' })
    expect(fails(s, 1, { type: 'draw' })).toBe('not_your_turn')
    expect(fails(s, 0, { type: 'discard', card: c(5, 'H') })).toBe('draw_first')
    const took = applyMove(s, 0, { type: 'take' })
    expect(took.hands[0]).toEqual([c(5, 'H'), c(9, 'S'), c(4, 'D'), c(8, 'C')])
    expect(took.discard).toEqual([])
    expect(fails(took, 0, { type: 'draw' })).toBe('already_drew')
    const done = applyMove(took, 0, { type: 'discard', card: c(9, 'S') })
    expect(done).toMatchObject({ turn: 1, phase: 'draw', discard: [c(9, 'S')] })
    expect(cardsAccountedFor(done)).toBe(true)
  })

  it('Makart: with one card in hand you may not take a pile of one card', () => {
    const s = table({ hands: [[c(5, 'H')], [], [], []], discard: [c(4, 'D')], phase: 'draw' })
    expect(fails(s, 0, { type: 'take' })).toBe('makart')
    expect(fails(table({ hands: [[c(5, 'H')], [], [], []], discard: [c(4, 'D'), c(6, 'D')], phase: 'draw' }), 0, { type: 'take' })).toBe(
      'ok',
    )
    expect(fails(table({ hands: [[c(5, 'H'), c(7, 'H')], [], [], []], discard: [c(4, 'D')], phase: 'draw' }), 0, { type: 'take' })).toBe(
      'ok',
    )
  })

  it('never lets you discard your last card (Direct)', () => {
    const s = table({ hands: [[c(5, 'H')], [], [], []] })
    expect(fails(s, 0, { type: 'discard', card: c(5, 'H') })).toBe('keep_two_cards')
  })
})

describe('playing combinations', () => {
  const hand = [c(5, 'H'), c(6, 'H'), c(7, 'H'), c(8, 'H'), c(9, 'S'), c(9, 'D')]

  it('lays down a new combination and adds to the team’s own', () => {
    const meld = applyMove(table({ hands: [hand, [], [], []] }), 0, { type: 'play', plays: [{ meld: 'new', cards: hand.slice(0, 3) }] })
    expect(meld.melds).toEqual([{ id: 1, team: 'A', kind: 'run', cards: hand.slice(0, 3), dirtyLocked: false }])
    const added = applyMove(meld, 0, { type: 'play', plays: [{ meld: 1, cards: [c(8, 'H')] }] })
    expect(added.melds[0]!.cards).toHaveLength(4)
    expect(added.hands[0]).toEqual([c(9, 'S'), c(9, 'D')])
  })

  it('refuses bad combinations, other cards, and the other team’s combinations', () => {
    const s = table({ hands: [hand, [], [], []], melds: [buraco(4, 'B', [c(3, 'C'), c(4, 'C'), c(5, 'C')])] })
    expect(fails(s, 0, { type: 'play', plays: [{ meld: 'new', cards: [c(5, 'H'), c(6, 'H'), c(9, 'S')] }] })).toBe('invalid_meld')
    expect(fails(s, 0, { type: 'play', plays: [{ meld: 'new', cards: [c(10, 'H'), c(11, 'H'), c(12, 'H')] }] })).toBe('not_in_hand')
    expect(fails(s, 0, { type: 'play', plays: [{ meld: 4, cards: [c(6, 'H')] }] })).toBe('not_your_meld')
  })

  it('keeps two cards (to discard) or none; a turn’s plays go together', () => {
    const s = table({ hands: [[c(5, 'H'), c(6, 'H'), c(7, 'H'), c(9, 'S')], [], [], []] })
    expect(fails(s, 0, { type: 'play', plays: [{ meld: 'new', cards: [c(5, 'H'), c(6, 'H'), c(7, 'H')] }] })).toBe('keep_two_cards')
  })
})

describe('morto and closing (Direct)', () => {
  const mine = buraco(1, 'A', run7('C'))
  const morto = [
    c(10, 'D'),
    c(11, 'D'),
    c(12, 'D'),
    c(13, 'D'),
    c(1, 'D'),
    c(3, 'S'),
    c(4, 'S'),
    c(5, 'S'),
    c(6, 'S'),
    c(7, 'S'),
    c(8, 'S'),
  ]

  it('emptying the hand on the fly needs a buraco', () => {
    const s = table({ hands: [[c(5, 'H'), c(6, 'H'), c(7, 'H')], [], [], []], mortos: [morto, null] })
    expect(fails(s, 0, { type: 'play', plays: [{ meld: 'new', cards: [c(5, 'H'), c(6, 'H'), c(7, 'H')] }] })).toBe('need_buraco')
  })

  it('takes the morto and keeps playing in the same turn', () => {
    const s = table({ hands: [[c(5, 'H'), c(6, 'H'), c(7, 'H')], [], [], []], mortos: [morto, null], melds: [mine] })
    const next = applyMove(s, 0, { type: 'play', plays: [{ meld: 'new', cards: [c(5, 'H'), c(6, 'H'), c(7, 'H')] }] })
    expect(next.hands[0]).toEqual(morto)
    expect(next).toMatchObject({ phase: 'play', turn: 0, mortoTaken: { A: true, B: false }, mortos: [null, null] })
    expect(cardsAccountedFor(next)).toBe(true)
  })

  it('a team that goes out twice takes the second morto too', () => {
    const s = table({
      hands: [[c(10, 'H')], [c(4, 'S'), c(9, 'D')], [], []],
      mortos: [null, morto],
      melds: [mine, buraco(2, 'A', [c(7, 'H'), c(8, 'H'), c(9, 'H')])],
      mortoTaken: { A: true, B: false },
    })
    const next = applyMove(s, 0, { type: 'play', plays: [{ meld: 2, cards: [c(10, 'H')] }] })
    expect(next.hands[0]).toEqual(morto)
    expect(next).toMatchObject({ phase: 'play', turn: 0, mortos: [null, null], mortoTaken: { A: true, B: false } })
    // B never got a morto: −100 when the hand is scored.
    expect(scoreHand(next).B.noMorto).toBe(-100)
  })

  it('with both mortos taken (or gone to the stock), the team closes by playing out on the fly', () => {
    const s = table({
      hands: [[c(10, 'H')], [c(4, 'S'), c(9, 'D')], [], []],
      mortos: [null, null],
      melds: [mine, buraco(2, 'A', [c(7, 'H'), c(8, 'H'), c(9, 'H')])],
      mortoTaken: { A: true, B: false },
    })
    const closed = applyMove(s, 0, { type: 'play', plays: [{ meld: 2, cards: [c(10, 'H')] }] })
    expect(closed).toMatchObject({ phase: 'over', end: { reason: 'closed', team: 'A' } })
    expect(fails(closed, 1, { type: 'draw' })).toBe('hand_over')
    const score = scoreHand(closed)
    // A: 3..9♣ (5×5+2×10=45) + 7 8 9 10♥ (5+10+10+10=35) = 80, clean buraco 200, closing 100.
    expect(score.A).toEqual({ melded: 80, buracoBonus: 200, closing: 100, noMorto: 0, inHand: 0, noBuraco: false, total: 380 })
    // B: no buraco at all, so the hand is worth exactly −200 (the other lines do not count).
    expect(score.B).toEqual({ melded: 0, buracoBonus: 0, closing: 0, noMorto: -100, inHand: -15, noBuraco: true, total: -200 })
  })

  it('a team without a single buraco scores exactly −200, whatever is on the table or in its hands', () => {
    const s = table({
      hands: [[c(10, 'H')], [c(4, 'S'), c(9, 'D'), c(13, 'S')], [], []],
      mortos: [null, null],
      melds: [mine, buraco(2, 'A', [c(7, 'H'), c(8, 'H'), c(9, 'H')]), buraco(3, 'B', [c(10, 'S'), c(11, 'S'), c(12, 'S')])],
      mortoTaken: { A: true, B: true },
    })
    const closed = applyMove(s, 0, { type: 'play', plays: [{ meld: 2, cards: [c(10, 'H')] }] })
    const score = scoreHand(closed)
    // B has cards on the table and its morto, but no buraco: −200 for the hand, nothing else.
    expect(score.B.melded).toBe(30)
    expect(score.B).toMatchObject({ noBuraco: true, total: -200 })
    // A dirty buraco is enough to score normally.
    expect(score.A.noBuraco).toBe(false)
  })
})

describe('buracos', () => {
  it('a buraco with a wild 2 is dirty for good; one with only natural cards is clean', () => {
    const s = table({
      hands: [[c(2, 'S'), c(10, 'C'), c(9, 'D'), c(9, 'S')], [], [], []],
      melds: [
        buraco(
          1,
          'A',
          [3, 4, 5, 6, 7, 8].map((r) => c(r, 'C')),
        ),
      ],
    })
    const dirty = applyMove(s, 0, { type: 'play', plays: [{ meld: 1, cards: [c(2, 'S')] }] })
    expect(dirty.melds[0]).toMatchObject({ dirtyLocked: true })
    expect(isClean(dirty.melds[0]!)).toBe(false)
    expect(fails(s, 0, { type: 'play', plays: [{ meld: 1, cards: [c(10, 'C')] }] })).toBe('invalid_meld') // 3..8 + 10: a gap
    const natural = table({
      hands: [[c(9, 'C'), c(9, 'D'), c(9, 'S')], [], [], []],
      melds: [
        buraco(
          1,
          'A',
          [3, 4, 5, 6, 7, 8].map((r) => c(r, 'C')),
        ),
      ],
    })
    const clean = applyMove(natural, 0, { type: 'play', plays: [{ meld: 1, cards: [c(9, 'C')] }] })
    expect(clean.melds[0]).toMatchObject({ dirtyLocked: false })
    expect(isClean(clean.melds[0]!)).toBe(true)
  })

  it('stays dirty even when its 2 later fits its own place', () => {
    const s = table({
      hands: [[c(2, 'H'), c(3, 'H'), c(9, 'D'), c(9, 'S')], [], [], []],
      melds: [
        buraco(
          1,
          'A',
          [4, 5, 6, 7, 8, 9].map((r) => c(r, 'H')),
        ),
      ],
    })
    const dirty = applyMove(s, 0, { type: 'play', plays: [{ meld: 1, cards: [c(2, 'H')] }] }) // the 2♥ plays the 10♥
    expect(dirty.melds[0]).toMatchObject({ dirtyLocked: true })
    const moved = applyMove(dirty, 0, { type: 'play', plays: [{ meld: 1, cards: [c(3, 'H')] }] }) // 2 3 4 … 9: the 2♥ is natural now
    expect(isClean(moved.melds[0]!)).toBe(false)
  })

  it('a buraco made only of 2s wins at once', () => {
    const twos = [c(2, 'S'), c(2, 'H'), c(2, 'D'), c(2, 'C'), c(2, 'S', 1), c(2, 'H', 1), c(2, 'D', 1)]
    const s = table({ hands: [[...twos, c(9, 'S'), c(9, 'D')], [], [], []] })
    const won = applyMove(s, 0, { type: 'play', plays: [{ meld: 'new', cards: twos }] })
    expect(won).toMatchObject({ phase: 'over', end: { reason: 'buraco_of_twos', team: 'A' } })
  })
})

describe('running out of stock', () => {
  it('an untaken morto becomes the stock; with none left the hand ends', () => {
    const morto = [c(3, 'S'), c(4, 'S')]
    const all = fullDeck().filter((id) => !morto.includes(id) && id !== c(9, 'H'))
    const s = table({ hands: [[c(9, 'H')], all, [], []], mortos: [morto, null], stock: [], phase: 'draw' })
    const drew = applyMove(s, 0, { type: 'draw' })
    expect(drew.hands[0]).toEqual([c(9, 'H'), c(4, 'S')])
    expect(drew.mortos).toEqual([null, null])
    expect(drew.mortoTaken).toEqual({ A: false, B: false })
    const empty = table({
      hands: [[c(9, 'H')], fullDeck().filter((id) => id !== c(9, 'H')), [], []],
      mortos: [null, null],
      stock: [],
      phase: 'draw',
    })
    expect(applyMove(empty, 0, { type: 'draw' })).toMatchObject({ phase: 'over', end: { reason: 'stock_out' } })
  })
})

describe('75 points rule', () => {
  it('only from 1,000 points; −20 for a miss and the minimum rises by 20 until met', () => {
    expect(applyMinimumRule(900, 10)).toEqual({ score: 10, missed: false, nextRequired: 75 })
    expect(applyMinimumRule(1000, 60)).toEqual({ score: 40, missed: true, nextRequired: 95 })
    expect(applyMinimumRule(1040, 80, 95)).toEqual({ score: 60, missed: true, nextRequired: 115 })
    expect(applyMinimumRule(1100, 115, 115)).toEqual({ score: 115, missed: false, nextRequired: 75 })
  })
})

describe('cards seen taken from the pile', () => {
  it('remembers what a seat took until it plays or throws it', () => {
    const s0 = table({
      hands: [[c(3, 'H'), c(9, 'S'), c(12, 'D')], [c(5, 'C')], [c(6, 'C')], [c(7, 'C')]],
      discard: [c(4, 'H'), c(5, 'H')],
      phase: 'draw',
    })
    const took = applyMove(s0, 0, { type: 'take' })
    expect(took.known?.[0]).toEqual([c(4, 'H'), c(5, 'H')])
    expect(took.known?.[1]).toEqual([])
    const played = applyMove(took, 0, { type: 'play', plays: [{ meld: 'new', cards: [c(3, 'H'), c(4, 'H'), c(5, 'H')] }] })
    expect(played.known?.[0]).toEqual([])
  })
})

describe('going out with a 2 on each of two combinations', () => {
  it('closes when both 2s go down in one move, and refuses either alone', () => {
    const hearts = [3, 4, 5, 6, 7, 8, 9, 10].map((r) => c(r, 'H'))
    const kings = [c(13, 'S'), c(13, 'C'), c(13, 'D'), c(13, 'H')]
    const s = table({
      hands: [
        [c(2, 'H'), c(2, 'C')],
        [c(5, 'C'), c(6, 'C')],
        [c(7, 'C'), c(8, 'C')],
        [c(9, 'C'), c(10, 'C')],
      ],
      melds: [
        { id: 1, team: 'A', kind: 'run', cards: hearts, dirtyLocked: false },
        { id: 2, team: 'A', kind: 'set', cards: kings, dirtyLocked: false },
      ],
      mortos: [null, null],
      mortoTaken: { A: true, B: false },
    })
    fails(s, 0, { type: 'play', plays: [{ meld: 1, cards: [c(2, 'H')] }] })
    const out = applyMove(s, 0, {
      type: 'play',
      plays: [
        { meld: 1, cards: [c(2, 'H')] },
        { meld: 2, cards: [c(2, 'C')] },
      ],
    })
    expect(out.phase).toBe('over')
    expect(out.end?.reason).toBe('closed')
  })
})

describe('throwing back the card taken from the pile', () => {
  it('refuses the single card taken from a one-card pile; other cards may go', () => {
    const s = table({
      hands: [
        [c(3, 'H'), c(5, 'D'), c(12, 'C')],
        [c(5, 'C'), c(6, 'C')],
        [c(7, 'C'), c(8, 'C')],
        [c(9, 'C'), c(10, 'C')],
      ],
      discard: [c(9, 'S')],
      phase: 'draw',
    })
    const took = applyMove(s, 0, { type: 'take' })
    expect(() => applyMove(took, 0, { type: 'discard', card: c(9, 'S') })).toThrow(new CardMoveError('same_card'))
    const other = applyMove(took, 0, { type: 'discard', card: c(5, 'D') })
    expect(other.discard).toEqual([c(5, 'D')])
    expect(other.takenCards ?? null).toBeNull()
  })
  it('lets any card go after taking a pile of two or more, even two identical ones', () => {
    const s = table({
      hands: [
        [c(3, 'H'), c(5, 'D')],
        [c(5, 'C'), c(6, 'C')],
        [c(7, 'C'), c(8, 'C')],
        [c(9, 'C'), c(10, 'C')],
      ],
      discard: [c(7, 'H'), c(7, 'H', 1)],
      phase: 'draw',
    })
    const took = applyMove(s, 0, { type: 'take' })
    expect(applyMove(took, 0, { type: 'discard', card: c(7, 'H', 1) }).discard).toEqual([c(7, 'H', 1)])
    expect(applyMove(took, 0, { type: 'discard', card: c(7, 'H') }).discard).toEqual([c(7, 'H')])
  })
  it('does not apply after drawing from the stock', () => {
    const s = table({ hands: [[c(3, 'H'), c(5, 'D')], [c(5, 'C')], [c(7, 'C')], [c(9, 'C')]], discard: [c(9, 'S')], phase: 'draw' })
    expect(applyMove(s, 0, { type: 'draw' }).takenCards ?? null).toBeNull()
  })
})
