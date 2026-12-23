import { HAND_SIZE, WILD_RANK, cardOf, fullDeck, shuffle } from './cards'
import { BURACO_SIZE, type MeldKind, analyzeMeld } from './melds'

/**
 * One hand of Buraco (Professional, Direct, Makart), as a pure state machine. The server applies
 * moves with `applyMove`; the same code previews moves on the phone. Rules: docs/SPEC.md, "Cards tab".
 *
 * Seats 0..3 play clockwise; seats 0 and 2 are team A, 1 and 3 team B.
 */
export type Seat = 0 | 1 | 2 | 3
export type CardTeam = 'A' | 'B'
export const teamOfSeat = (seat: Seat): CardTeam => (seat % 2 === 0 ? 'A' : 'B')
export const nextSeat = (seat: Seat): Seat => ((seat + 1) % 4) as Seat

export interface TableMeld {
  readonly id: number
  readonly team: CardTeam
  readonly kind: MeldKind
  /** Card ids, in the order they were played. */
  readonly cards: readonly number[]
  /** Became a buraco while holding a wild 2: dirty for good. */
  readonly dirtyLocked: boolean
}

export type HandEnd =
  | { readonly reason: 'closed'; readonly team: CardTeam }
  /** A buraco made only of 2s: that team wins the game outright. */
  | { readonly reason: 'buraco_of_twos'; readonly team: CardTeam }
  /** The stock and every untaken morto ran out. */
  | { readonly reason: 'stock_out' }

export interface HandState {
  readonly hands: readonly (readonly number[])[]
  readonly stock: readonly number[]
  /** Bottom first; the last card is the top. */
  readonly discard: readonly number[]
  /** The two mortos; null once taken (or turned into the stock). */
  readonly mortos: readonly (readonly number[] | null)[]
  readonly mortoTaken: Readonly<Record<CardTeam, boolean>>
  readonly melds: readonly TableMeld[]
  readonly turn: Seat
  readonly phase: 'draw' | 'play' | 'over'
  readonly end: HandEnd | null
  /**
   * Cards each seat took from the discard pile and still holds: public knowledge (everyone at the
   * table saw them), used by the computer players. Absent on hands saved before it existed.
   */
  readonly known?: readonly (readonly number[])[]
  /** The cards the player on turn took from the pile this turn: none of them may be thrown back. */
  readonly takenCards?: readonly number[] | null
}

export type Move =
  | { readonly type: 'draw' }
  | { readonly type: 'take' }
  /** Any number of new combinations and additions, applied together. */
  | { readonly type: 'play'; readonly plays: readonly Play[] }
  | { readonly type: 'discard'; readonly card: number }

export type Play =
  { readonly meld: 'new'; readonly cards: readonly number[] } | { readonly meld: number; readonly cards: readonly number[] }

export type MoveError =
  | 'hand_over'
  | 'not_your_turn'
  | 'draw_first'
  | 'already_drew'
  | 'discard_empty'
  | 'makart'
  | 'not_in_hand'
  | 'invalid_meld'
  | 'not_your_meld'
  | 'keep_two_cards'
  | 'need_buraco'
  | 'empty_play'
  | 'same_card'

export class CardMoveError extends Error {
  constructor(readonly code: MoveError) {
    super(code)
    this.name = 'CardMoveError'
  }
}

/** Deals a hand: 11 cards each starting left of the dealer, two mortos of 11, one card turned up. */
export function deal(random: () => number, dealer: Seat = 0): HandState {
  const deck = shuffle(fullDeck(), random)
  const hands: number[][] = [[], [], [], []]
  let seat = nextSeat(dealer)
  for (let i = 0; i < HAND_SIZE * 4; i++) {
    hands[seat]!.push(deck.pop()!)
    seat = nextSeat(seat)
  }
  const mortos = [deck.splice(-HAND_SIZE), deck.splice(-HAND_SIZE)]
  const discard = [deck.pop()!]
  return {
    hands,
    stock: deck,
    discard,
    mortos,
    mortoTaken: { A: false, B: false },
    melds: [],
    turn: nextSeat(dealer),
    phase: 'draw',
    end: null,
  }
}

export const isBuraco = (m: TableMeld): boolean => m.cards.length >= BURACO_SIZE
export const isClean = (m: TableMeld): boolean => !m.dirtyLocked && analyzeMeld(m.cards, m.kind)?.wild === null
export const teamHasBuraco = (s: HandState, team: CardTeam): boolean => s.melds.some((m) => m.team === team && isBuraco(m))

const withHand = (s: HandState, seat: Seat, hand: readonly number[]): HandState['hands'] => s.hands.map((h, i) => (i === seat ? hand : h))

function draw(s: HandState, seat: Seat): HandState {
  let stock = s.stock
  let mortos = s.mortos
  if (stock.length === 0) {
    // An untaken morto becomes the stock; with none left the hand ends.
    const i = mortos.findIndex((m) => m !== null)
    if (i === -1) return { ...s, phase: 'over', end: { reason: 'stock_out' } }
    stock = mortos[i]!
    mortos = mortos.map((m, j) => (j === i ? null : m))
  }
  const card = stock[stock.length - 1]!
  return { ...s, stock: stock.slice(0, -1), mortos, hands: withHand(s, seat, [...s.hands[seat]!, card]), phase: 'play', takenCards: null }
}

function take(s: HandState, seat: Seat): HandState {
  if (s.discard.length === 0) throw new CardMoveError('discard_empty')
  // Makart: one card in hand and one card on the pile → draw from the stock instead.
  if (s.hands[seat]!.length === 1 && s.discard.length === 1) throw new CardMoveError('makart')
  const known = [0, 1, 2, 3].map((i) => [...(s.known?.[i] ?? []), ...(i === seat ? s.discard : [])])
  return { ...s, discard: [], hands: withHand(s, seat, [...s.hands[seat]!, ...s.discard]), phase: 'play', known, takenCards: s.discard }
}

function play(s: HandState, seat: Seat, plays: readonly Play[]): HandState {
  if (plays.length === 0 || plays.some((p) => p.cards.length === 0)) throw new CardMoveError('empty_play')
  const team = teamOfSeat(seat)
  const hand = [...s.hands[seat]!]
  const used = plays.flatMap((p) => p.cards)
  if (new Set(used).size !== used.length) throw new CardMoveError('not_in_hand')
  for (const id of used) {
    const i = hand.indexOf(id)
    if (i === -1) throw new CardMoveError('not_in_hand')
    hand.splice(i, 1)
  }
  let melds = [...s.melds]
  let nextId = melds.reduce((max, m) => Math.max(max, m.id), 0) + 1
  for (const p of plays) {
    if (p.meld === 'new') {
      const shape = analyzeMeld(p.cards)
      if (!shape) throw new CardMoveError('invalid_meld')
      melds.push(lock({ id: nextId++, team, kind: shape.kind, cards: [...p.cards], dirtyLocked: false }))
    } else {
      const target = melds.find((m) => m.id === p.meld)
      if (!target) throw new CardMoveError('invalid_meld')
      if (target.team !== team) throw new CardMoveError('not_your_meld')
      const cards = [...target.cards, ...p.cards]
      if (!analyzeMeld(cards, target.kind)) throw new CardMoveError('invalid_meld')
      melds = melds.map((m) => (m.id === target.id ? lock({ ...m, cards }) : m))
    }
  }
  let next: HandState = { ...s, melds, hands: withHand(s, seat, hand) }

  const twos = melds.find((m) => m.team === team && isBuraco(m) && m.cards.every((id) => cardOf(id).rank === WILD_RANK))
  if (twos) return { ...next, phase: 'over', end: { reason: 'buraco_of_twos', team } }

  if (hand.length === 1) throw new CardMoveError('keep_two_cards')
  if (hand.length === 0) {
    // On the fly: take a morto while one is left on the table (a team that goes out twice before
    // the other team takes theirs gets both); with none left (taken or turned into the stock), it closes.
    if (!teamHasBuraco(next, team)) throw new CardMoveError('need_buraco')
    const i = next.mortos.findIndex((m) => m !== null)
    if (i !== -1) {
      next = {
        ...next,
        hands: withHand(next, seat, next.mortos[i]!),
        mortos: next.mortos.map((m, j) => (j === i ? null : m)),
        mortoTaken: { ...next.mortoTaken, [team]: true },
      }
    } else {
      return { ...next, phase: 'over', end: { reason: 'closed', team } }
    }
  }
  return next
}

/** A buraco that holds a wild 2 is dirty for good, whatever happens to the 2 later. */
function lock(m: TableMeld): TableMeld {
  if (m.dirtyLocked || m.cards.length < BURACO_SIZE) return m
  return analyzeMeld(m.cards, m.kind)?.wild !== null ? { ...m, dirtyLocked: true } : m
}

/** Whether a card matches (same rank and suit) one taken from the pile this turn. */
export function blockedThrow(s: HandState, card: number): boolean {
  const c = cardOf(card)
  return (s.takenCards ?? []).some((id) => {
    const t = cardOf(id)
    return t.rank === c.rank && t.suit === c.suit
  })
}

function discard(s: HandState, seat: Seat, card: number): HandState {
  const hand = s.hands[seat]!
  if (!hand.includes(card)) throw new CardMoveError('not_in_hand')
  // Direct: the last card can never be discarded.
  if (hand.length < 2) throw new CardMoveError('keep_two_cards')
  // No card taken from the pile this turn can be thrown straight back, nor an identical one from
  // the other deck (it looks the same on the table), unless the hand holds nothing else to throw.
  if (blockedThrow(s, card) && hand.some((id) => !blockedThrow(s, id))) throw new CardMoveError('same_card')
  return {
    ...s,
    takenCards: null,
    hands: withHand(
      s,
      seat,
      hand.filter((id) => id !== card),
    ),
    discard: [...s.discard, card],
    turn: nextSeat(seat),
    phase: 'draw',
  }
}

/** Applies one move by `seat`, or throws a CardMoveError. Never mutates `s`. */
export function applyMove(s: HandState, seat: Seat, move: Move): HandState {
  const next = step(s, seat, move)
  // What a seat took and has since played or thrown is no longer in its hand.
  if (!next.known) return next
  return { ...next, known: next.known.map((ids, i) => ids.filter((id) => next.hands[i]!.includes(id))) }
}

function step(s: HandState, seat: Seat, move: Move): HandState {
  if (s.phase === 'over') throw new CardMoveError('hand_over')
  if (seat !== s.turn) throw new CardMoveError('not_your_turn')
  switch (move.type) {
    case 'draw':
      if (s.phase !== 'draw') throw new CardMoveError('already_drew')
      return draw(s, seat)
    case 'take':
      if (s.phase !== 'draw') throw new CardMoveError('already_drew')
      return take(s, seat)
    case 'play':
      if (s.phase !== 'play') throw new CardMoveError('draw_first')
      return play(s, seat, move.plays)
    case 'discard':
      if (s.phase !== 'play') throw new CardMoveError('draw_first')
      return discard(s, seat, move.card)
  }
}

/** Every card is somewhere exactly once (hands, stock, discard, mortos, table). For tests and the server's sanity check. */
export function cardsAccountedFor(s: HandState): boolean {
  const all = [...s.hands.flat(), ...s.stock, ...s.discard, ...s.mortos.flatMap((m) => m ?? []), ...s.melds.flatMap((m) => m.cards)]
  return all.length === 104 && new Set(all).size === 104
}
