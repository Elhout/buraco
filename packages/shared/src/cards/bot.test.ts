import { describe, expect, it } from 'vitest'
import { type Suit, cardId, fullDeck, seededRandom, shuffle } from './cards'
import { type HandState, type Move, type Seat, type TableMeld, applyMove, deal } from './engine'
import { botMove } from './bot'

const c = (rank: number, suit: Suit, deck: 0 | 1 = 0) => cardId(rank, suit, deck)

/**
 * A hand in progress, seen from seat 0. Its hand, the pile and the table are listed; the other
 * hands and the mortos are given as a number of cards, dealt from what is left (shuffled, the
 * same way every run); the rest is the stock.
 */
function table(p: {
  hand: number[]
  /** Cards held by seats 1, 2 and 3 (11 each unless given). */
  others?: [number, number, number]
  discard?: number[]
  /** Both mortos still on the table unless false. */
  mortos?: boolean
  melds?: TableMeld[]
  phase?: 'draw' | 'play'
  /** Cards left in the stock (the rest of the deck unless given). */
  stock?: number
}): HandState {
  const placed = new Set([...p.hand, ...(p.discard ?? []), ...(p.melds ?? []).flatMap((m) => m.cards)])
  const rest = shuffle(
    fullDeck().filter((id) => !placed.has(id)),
    seededRandom(5),
  )
  const take = (n: number): number[] => rest.splice(0, n)
  const others = (p.others ?? [11, 11, 11]).map(take)
  const mortos = p.mortos === false ? [null, null] : [take(11), take(11)]
  const stock = p.stock === undefined ? rest : take(p.stock)
  return {
    hands: [p.hand, ...others],
    stock,
    discard: p.discard ?? [],
    mortos,
    mortoTaken: p.mortos === false ? { A: true, B: true } : { A: false, B: false },
    melds: p.melds ?? [],
    turn: 0,
    phase: p.phase ?? 'play',
    end: null,
  }
}

const run = (id: number, team: 'A' | 'B', suit: Suit, from: number, to: number, deck: 0 | 1 = 0): TableMeld => ({
  id,
  team,
  kind: 'run',
  cards: Array.from({ length: to - from + 1 }, (_, i) => c(from + i, suit, deck)),
  dirtyLocked: false,
})
const kings = (id: number, team: 'A' | 'B'): TableMeld => ({
  id,
  team,
  kind: 'set',
  cards: [c(13, 'S', 1), c(13, 'H', 1), c(13, 'C', 1)],
  dirtyLocked: false,
})

/** Eleven cards that go with nothing much: no pair, no two of a suit within two of each other. */
const loose = [c(4, 'S'), c(9, 'S'), c(13, 'S'), c(6, 'H'), c(11, 'H'), c(3, 'D'), c(8, 'D'), c(12, 'D'), c(5, 'C'), c(10, 'C'), c(1, 'C')]

/** Plays the computer's moves for seat 0 until it throws a card (or the hand ends). */
function playTurn(start: HandState): { moves: Move[]; end: HandState } {
  let s = start
  const moves: Move[] = []
  while (s.phase !== 'over' && s.turn === 0) {
    const move = botMove(s, 0)
    moves.push(move)
    s = applyMove(s, 0, move)
    if (moves.length > 30) throw new Error('turn did not end')
  }
  return { moves, end: s }
}

describe('the computer player and the pile', () => {
  it('takes a single card that finishes a buraco, and plays it', () => {
    const s = table({ hand: loose.slice(0, 6), melds: [run(1, 'A', 'H', 3, 8, 1)], discard: [c(9, 'H')], phase: 'draw' })
    const { moves, end } = playTurn(s)
    expect(moves[0]).toEqual({ type: 'take' })
    expect(end.melds[0]!.cards).toContain(c(9, 'H'))
  })

  it('takes one card that pairs up with its hand, and does not throw that card straight back', () => {
    const s = table({ hand: loose, discard: [c(13, 'H')], phase: 'draw' })
    const { moves, end } = playTurn(s)
    expect(moves[0]).toEqual({ type: 'take' })
    expect(end.discard).not.toContain(c(13, 'H'))
  })

  it('draws from the stock rather than take one card it has no use for', () => {
    // 7♣ goes with nothing here: no 7, and no club within two of it.
    const hand = loose.filter((id) => id !== c(5, 'C'))
    expect(botMove(table({ hand, others: [10, 10, 10], discard: [c(7, 'C')], phase: 'draw' }), 0)).toEqual({ type: 'draw' })
  })

  it('but holding more cards than someone else, takes even that card: left there, the next player would pick up two', () => {
    const hand = loose.filter((id) => id !== c(5, 'C'))
    expect(botMove(table({ hand, others: [10, 8, 10], discard: [c(7, 'C')], phase: 'draw' }), 0)).toEqual({ type: 'take' })
  })

  it('takes a pile of several cards early in the hand', () => {
    const s = table({ hand: loose, discard: [c(7, 'C'), c(12, 'S', 1), c(4, 'D', 1)], phase: 'draw' })
    expect(botMove(s, 0)).toEqual({ type: 'take' })
  })

  it('leaves a pile it cannot use when the other team is about to close: the cards would only count against it', () => {
    const s = table({
      hand: [c(4, 'C'), c(9, 'S'), c(13, 'S')],
      others: [1, 11, 2],
      melds: [run(1, 'B', 'H', 3, 9, 1), run(2, 'A', 'D', 3, 9, 1)],
      mortos: false,
      discard: [c(6, 'H'), c(12, 'D'), c(1, 'H')],
      phase: 'draw',
    })
    expect(botMove(s, 0)).toEqual({ type: 'draw' })
    // The same pile is worth having while the hand still has a long way to go.
    expect(botMove({ ...s, melds: [], mortos: [s.stock.slice(0, 11), s.stock.slice(11, 22)], stock: s.stock.slice(22) }, 0)).toEqual({
      type: 'take',
    })
  })

  it('leaves it too when it is one card from going out itself', () => {
    const s = table({
      hand: [c(10, 'H')],
      melds: [run(1, 'A', 'H', 3, 9), kings(2, 'A')],
      discard: [c(7, 'C'), c(12, 'S'), c(4, 'D', 1)],
      phase: 'draw',
    })
    expect(botMove(s, 0)).toEqual({ type: 'draw' })
  })

  it('with the stock gone, takes the pile only to put cards on the table', () => {
    const base = {
      hand: loose.slice(0, 5),
      others: [6, 6, 6] as [number, number, number],
      melds: [run(1, 'A', 'H', 3, 8, 1)],
      mortos: false,
    }
    expect(botMove(table({ ...base, discard: [c(9, 'H')], phase: 'draw', stock: 0 }), 0)).toEqual({ type: 'take' })
    expect(botMove(table({ ...base, discard: [c(7, 'C')], phase: 'draw', stock: 0 }), 0)).toEqual({ type: 'draw' })
  })
})

describe('the computer player going out', () => {
  it('plays its whole hand in one move to take the morto, and keeps playing with it', () => {
    const s = table({ hand: [c(10, 'H'), c(13, 'D')], melds: [run(1, 'A', 'H', 3, 9), kings(2, 'A')] })
    const move = botMove(s, 0)
    expect(move.type).toBe('play')
    const after = applyMove(s, 0, move)
    expect(after.mortoTaken.A).toBe(true)
    expect(after.turn).toBe(0)
    expect(after.hands[0]).toHaveLength(11)
  })

  it('uses a 2 to go out when that is what it takes', () => {
    const s = table({ hand: [c(10, 'H'), c(2, 'C'), c(6, 'D'), c(7, 'D')], melds: [run(1, 'A', 'H', 3, 9)] })
    expect(applyMove(s, 0, botMove(s, 0)).mortoTaken.A).toBe(true)
  })

  it('closes the hand once no morto is left', () => {
    const s = table({ hand: [c(10, 'H'), c(13, 'D')], melds: [run(1, 'A', 'H', 3, 9), kings(2, 'A')], mortos: false })
    expect(applyMove(s, 0, botMove(s, 0)).end).toEqual({ reason: 'closed', team: 'A' })
  })

  it('does not go out without a buraco (the rules refuse it): it lays down what it can and throws a card', () => {
    const s = table({ hand: [c(10, 'H'), c(13, 'D'), c(4, 'S')], melds: [run(1, 'A', 'H', 5, 9), kings(2, 'A')] })
    const { end } = playTurn(s)
    expect(end.mortoTaken.A).toBe(false)
    expect(end.turn).toBe(1)
  })

  it('down to its last cards, keeps one that goes on the table (the next card that fits takes it out) and throws the other', () => {
    const s = table({ hand: [c(10, 'H'), c(5, 'C')], melds: [run(1, 'A', 'H', 3, 9), kings(2, 'A')] })
    const { end } = playTurn(s)
    expect(end.hands[0]).toEqual([c(10, 'H')])
    expect(end.discard).toEqual([c(5, 'C')])
  })
})

describe('the computer player and its 2s', () => {
  const junk = [c(4, 'S'), c(13, 'S'), c(11, 'D'), c(6, 'C')]
  it('with a buraco already made, keeps a 2 in hand rather than dirty a run that can still be a clean buraco', () => {
    const s = table({ hand: [c(2, 'C'), ...junk], melds: [run(1, 'A', 'S', 5, 11, 1), run(2, 'A', 'H', 3, 8)] })
    const { moves, end } = playTurn(s)
    expect(moves.every((m) => m.type !== 'play')).toBe(true)
    expect(end.hands[0]).toContain(c(2, 'C'))
  })

  it('without a buraco yet, uses the 2 to make the first one: it opens the way to the morto', () => {
    const s = table({ hand: [c(2, 'C'), ...junk], melds: [run(2, 'A', 'H', 3, 8)] })
    expect(playTurn(s).end.melds[0]!.cards).toContain(c(2, 'C'))
  })

  it('never throws a 2 while it has anything else', () => {
    const s = table({ hand: [c(2, 'C'), c(2, 'S'), ...junk] })
    expect(playTurn(s).end.discard.some((id) => id % 13 === 1)).toBe(false)
  })
})

describe('the computer player and the other team', () => {
  it('does not throw the card that would finish their buraco', () => {
    const s = table({ hand: [c(9, 'D'), c(4, 'S'), c(4, 'H'), c(11, 'C')], melds: [run(1, 'B', 'D', 3, 8, 1)] })
    expect(playTurn(s).end.discard).not.toContain(c(9, 'D'))
  })

  it('lays its cards down, 2s and all, when they are about to close, rather than be caught with them', () => {
    const hand = [c(6, 'C'), c(7, 'C'), c(8, 'C'), c(12, 'S'), c(12, 'H'), c(2, 'D'), c(4, 'H'), c(9, 'D')]
    const s = table({ hand, others: [1, 11, 1], melds: [run(1, 'B', 'H', 5, 11, 1), run(2, 'A', 'S', 3, 9, 1)], mortos: false })
    const { end } = playTurn(s)
    const down = end.melds.filter((m) => m.team === 'A').flatMap((m) => m.cards)
    expect(down).toEqual(expect.arrayContaining([c(6, 'C'), c(7, 'C'), c(8, 'C'), c(12, 'S'), c(12, 'H'), c(2, 'D')]))
  })
})

describe('the computer player plays fair', () => {
  /** The same table with every card this seat cannot see dealt again at random. */
  const reshuffled = (s: HandState, seat: Seat, random: () => number): HandState => {
    const known = s.known ?? [[], [], [], []]
    const shown = (i: number): number[] => s.hands[i]!.filter((id) => known[i]!.includes(id))
    const hidden = shuffle(
      [
        ...s.hands.flatMap((h, i) => (i === seat ? [] : h.filter((id) => !known[i]!.includes(id)))),
        ...s.stock,
        ...s.mortos.flatMap((m) => m ?? []),
      ],
      random,
    )
    const take = (n: number): number[] => hidden.splice(0, n)
    return {
      ...s,
      hands: s.hands.map((h, i) => (i === seat ? h : [...shown(i), ...take(h.length - shown(i).length)])),
      mortos: s.mortos.map((m) => (m ? take(m.length) : null)),
      stock: take(s.stock.length),
    }
  }

  it('gives the same move for the same table, whatever the cards it cannot see (the other hands, the stock, the mortos)', () => {
    const random = seededRandom(99)
    let checked = 0
    for (let seed = 1; seed <= 12; seed++) {
      let s = deal(seededRandom(seed), (seed % 4) as Seat)
      for (let n = 0; n < 400 && s.phase !== 'over'; n++) {
        const move = botMove(s, s.turn)
        if (n % 5 === 0) {
          expect(botMove(reshuffled(s, s.turn, random), s.turn), `hand ${seed}, move ${n}`).toEqual(move)
          checked++
        }
        s = applyMove(s, s.turn, move)
      }
    }
    expect(checked).toBeGreaterThan(300)
  }, 60_000)
})
