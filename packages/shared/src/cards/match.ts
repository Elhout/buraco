import { cardOf } from './cards'
import { botMove } from './bot'
import {
  type CardTeam,
  type HandEnd,
  type HandState,
  type Move,
  type Seat,
  type TableMeld,
  CardMoveError,
  applyMove,
  deal,
  nextSeat,
} from './engine'
import { MINIMUM_START, type TeamHandScore, applyMinimumRule, scoreHand } from './score'

/**
 * A whole game of cards: hands repeat until a team reaches the target (2,000). Used by practice
 * mode on the phone and by online tables on the server (supabase/functions/card-table runs a copy
 * of this folder; cards-parity.test.ts keeps them identical). Rules: docs/SPEC.md, "Cards tab".
 */
export const MATCH_TARGET = 2000

export interface HandResult {
  readonly score: Readonly<Record<CardTeam, TeamHandScore>>
  /** −20 when a team missed the 75 points rule this hand, else 0. */
  readonly minimumPenalty: Readonly<Record<CardTeam, number>>
  readonly end: HandEnd
}

/** What everyone at the table may know about the last move (never a drawn card). */
export type LastMove =
  | { readonly seat: Seat; readonly type: 'draw' }
  | { readonly seat: Seat; readonly type: 'take'; readonly count: number }
  | { readonly seat: Seat; readonly type: 'play'; readonly count: number }
  | { readonly seat: Seat; readonly type: 'discard'; readonly card: number }

export interface Match {
  readonly hand: HandState
  readonly dealer: Seat
  readonly target: number
  readonly totals: Readonly<Record<CardTeam, number>>
  /** The 75 points rule minimum for each team's next hand. */
  readonly required: Readonly<Record<CardTeam, number>>
  readonly results: readonly HandResult[]
  readonly lastMove: LastMove | null
  /** Set when the game is decided. */
  readonly winner: CardTeam | null
}

/** A new game; the dealer defaults to seat 3, so seat 0 plays first. */
export function newMatch(random: () => number, target = MATCH_TARGET, dealer: Seat = 3): Match {
  return {
    hand: deal(random, dealer),
    dealer,
    target,
    totals: { A: 0, B: 0 },
    required: { A: MINIMUM_START, B: MINIMUM_START },
    results: [],
    lastMove: null,
    winner: null,
  }
}

/** The team at or past the target with more points; none while level or short of it. */
export function matchWinner(t: Readonly<Record<CardTeam, number>>, target = MATCH_TARGET): CardTeam | null {
  if (Math.max(t.A, t.B) < target || t.A === t.B) return null
  return t.A > t.B ? 'A' : 'B'
}

/** Records a finished hand: scores, the 75 points rule, the totals and a winner if any. */
function settle(m: Match): Match {
  const end = m.hand.end!
  const score = scoreHand(m.hand)
  const rule = {
    A: applyMinimumRule(m.totals.A, score.A.total, m.required.A),
    B: applyMinimumRule(m.totals.B, score.B.total, m.required.B),
  }
  const totals = { A: m.totals.A + rule.A.score, B: m.totals.B + rule.B.score }
  return {
    ...m,
    totals,
    required: { A: rule.A.nextRequired, B: rule.B.nextRequired },
    results: [...m.results, { score, minimumPenalty: { A: rule.A.score - score.A.total, B: rule.B.score - score.B.total }, end }],
    winner: end.reason === 'buraco_of_twos' ? end.team : matchWinner(totals, m.target),
  }
}

const publicMove = (seat: Seat, move: Move, before: HandState): LastMove => {
  switch (move.type) {
    case 'draw':
      return { seat, type: 'draw' }
    case 'take':
      return { seat, type: 'take', count: before.discard.length }
    case 'play':
      return { seat, type: 'play', count: move.plays.reduce((n, p) => n + p.cards.length, 0) }
    case 'discard':
      return { seat, type: 'discard', card: move.card }
  }
}

/** Applies a move; throws CardMoveError when it is not allowed. */
export function matchStep(m: Match, seat: Seat, move: Move): Match {
  if (m.winner) throw new CardMoveError('hand_over')
  const hand = applyMove(m.hand, seat, move)
  const next: Match = { ...m, hand, lastMove: publicMove(seat, move, m.hand) }
  return hand.phase === 'over' ? settle(next) : next
}

/** The computer's move for the seat on turn. */
export const botMatchStep = (m: Match): Match => matchStep(m, m.hand.turn, botMove(m.hand, m.hand.turn))

/** Deals the next hand (the deal passes to the left). */
export function nextHand(m: Match, random: () => number): Match {
  if (m.hand.phase !== 'over' || m.winner) throw new CardMoveError('hand_over')
  const dealer = nextSeat(m.dealer)
  return { ...m, dealer, hand: deal(random, dealer), lastMove: null }
}

/** The table as everyone sees it: no card in a hand, the stock or a morto is shown. */
export interface TableView {
  readonly handNo: number
  readonly dealer: Seat
  readonly target: number
  readonly totals: Readonly<Record<CardTeam, number>>
  readonly required: Readonly<Record<CardTeam, number>>
  readonly results: readonly HandResult[]
  readonly winner: CardTeam | null
  readonly lastMove: LastMove | null
  readonly turn: Seat
  readonly phase: HandState['phase']
  readonly end: HandEnd | null
  readonly stockCount: number
  readonly discard: readonly number[]
  readonly melds: readonly TableMeld[]
  /** Whether each morto is still on the table. */
  readonly mortos: readonly boolean[]
  readonly mortoTaken: Readonly<Record<CardTeam, boolean>>
  readonly handCounts: readonly number[]
}

export function tableView(m: Match): TableView {
  const h = m.hand
  return {
    handNo: m.results.length + (h.phase === 'over' ? 0 : 1),
    dealer: m.dealer,
    target: m.target,
    totals: m.totals,
    required: m.required,
    results: m.results,
    winner: m.winner,
    lastMove: m.lastMove,
    turn: h.turn,
    phase: h.phase,
    end: h.end,
    stockCount: h.stock.length,
    discard: h.discard,
    melds: h.melds,
    mortos: h.mortos.map((x) => x !== null),
    mortoTaken: h.mortoTaken,
    handCounts: h.hands.map((x) => x.length),
  }
}

const isCard = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 0 && (x as number) < 104
const isCardList = (x: unknown): x is number[] => Array.isArray(x) && x.length > 0 && x.length <= 104 && x.every(isCard)

/** A move sent by a player, checked for shape only (the engine checks the rules). Null when malformed. */
export function parseMove(x: unknown): Move | null {
  if (typeof x !== 'object' || x === null) return null
  const o = x as Record<string, unknown>
  if (o.type === 'draw' || o.type === 'take') return { type: o.type }
  if (o.type === 'discard') return isCard(o.card) ? { type: 'discard', card: o.card } : null
  if (o.type !== 'play' || !Array.isArray(o.plays) || o.plays.length === 0 || o.plays.length > 20) return null
  const plays = []
  for (const p of o.plays as unknown[]) {
    if (typeof p !== 'object' || p === null) return null
    const { meld, cards } = p as Record<string, unknown>
    if (!isCardList(cards) || new Set(cards).size !== cards.length) return null
    if (meld === 'new') plays.push({ meld: 'new' as const, cards })
    else if (Number.isInteger(meld) && (meld as number) > 0) plays.push({ meld: meld as number, cards })
    else return null
  }
  return { type: 'play', plays }
}

/** Short text for a card, for logs: "10♥", "A♠". */
export const cardText = (id: number): string => {
  const c = cardOf(id)
  const rank = c.rank === 1 ? 'A' : c.rank === 11 ? 'J' : c.rank === 12 ? 'Q' : c.rank === 13 ? 'K' : String(c.rank)
  return `${rank}${{ S: '♠', H: '♥', D: '♦', C: '♣' }[c.suit]}`
}
