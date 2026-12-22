import { cards } from '@buraco/shared'

/**
 * Practice mode: you (seat 0, team A, with the computer as your partner in seat 2) against two
 * computer players, on this phone only. Hands repeat until a team reaches the target. Pure;
 * tested in practice.test.ts. Rules: docs/SPEC.md, "Cards tab".
 */
export type Seat = cards.Seat
export type CardTeam = cards.CardTeam
export const ME: Seat = 0
export const PRACTICE_TARGET = 2000

export interface HandResult {
  readonly score: Readonly<Record<CardTeam, cards.TeamHandScore>>
  /** −20 when a team missed the 75 points rule this hand, else 0. */
  readonly minimumPenalty: Readonly<Record<CardTeam, number>>
  readonly end: cards.HandEnd
}

export interface PracticeMatch {
  readonly hand: cards.HandState
  readonly dealer: Seat
  readonly totals: Readonly<Record<CardTeam, number>>
  /** The 75 points rule minimum for each team's next hand. */
  readonly required: Readonly<Record<CardTeam, number>>
  readonly results: readonly HandResult[]
  /** Set when the match is decided. */
  readonly winner: CardTeam | null
}

export function newMatch(random: () => number): PracticeMatch {
  const dealer: Seat = 3 // so that you play first
  return {
    hand: cards.deal(random, dealer),
    dealer,
    totals: { A: 0, B: 0 },
    required: { A: cards.MINIMUM_START, B: cards.MINIMUM_START },
    results: [],
    winner: null,
  }
}

/** Records a finished hand: scores, the 75 points rule, the totals and a winner if any. */
function settle(m: PracticeMatch): PracticeMatch {
  const end = m.hand.end!
  const score = cards.scoreHand(m.hand)
  const rule = {
    A: cards.applyMinimumRule(m.totals.A, score.A.total, m.required.A),
    B: cards.applyMinimumRule(m.totals.B, score.B.total, m.required.B),
  }
  const totals = { A: m.totals.A + rule.A.score, B: m.totals.B + rule.B.score }
  const result: HandResult = {
    score,
    minimumPenalty: { A: rule.A.score - score.A.total, B: rule.B.score - score.B.total },
    end,
  }
  return {
    ...m,
    totals,
    required: { A: rule.A.nextRequired, B: rule.B.nextRequired },
    results: [...m.results, result],
    winner: end.reason === 'buraco_of_twos' ? end.team : matchWinner(totals),
  }
}

/** The team at or past the target with more points; none while level or short of it. */
export function matchWinner(t: Readonly<Record<CardTeam, number>>, target = PRACTICE_TARGET): CardTeam | null {
  if (Math.max(t.A, t.B) < target || t.A === t.B) return null
  return t.A > t.B ? 'A' : 'B'
}

/** Applies a move (yours or a bot's); throws cards.CardMoveError when it is not allowed. */
export function step(m: PracticeMatch, seat: Seat, move: cards.Move): PracticeMatch {
  const hand = cards.applyMove(m.hand, seat, move)
  const next = { ...m, hand }
  return hand.phase === 'over' ? settle(next) : next
}

/** The computer's next move in seat `seat` (it is that seat's turn). */
export const botStep = (m: PracticeMatch): PracticeMatch => step(m, m.hand.turn, cards.botMove(m.hand, m.hand.turn))

export function nextHand(m: PracticeMatch, random: () => number): PracticeMatch {
  const dealer = cards.nextSeat(m.dealer)
  return { ...m, dealer, hand: cards.deal(random, dealer) }
}

/** Your hand sorted for display: by suit then rank (aces high), or by rank then suit. 2s go last. */
export function sortHand(ids: readonly number[], by: 'suit' | 'rank'): number[] {
  const key = (id: number): [number, number] => {
    const c = cards.cardOf(id)
    const rank = c.rank === 2 ? 99 : c.rank === 1 ? 14 : c.rank
    const suit = cards.SUITS.indexOf(c.suit)
    return by === 'suit' ? [c.rank === 2 ? 9 : suit, rank] : [rank, suit]
  }
  return [...ids].sort((a, b) => {
    const [a1, a2] = key(a)
    const [b1, b2] = key(b)
    return a1 - b1 || a2 - b2 || a - b
  })
}

/** Cards you are laying down this turn, applied together when you confirm. */
export type Staged = readonly cards.Play[]

export const stagedCards = (staged: Staged): Set<number> => new Set(staged.flatMap((p) => p.cards))

/** Adds selected cards to the plan: a new combination, or onto one of your team's combinations. */
export function stage(staged: Staged, target: 'new' | number, selected: readonly number[]): Staged {
  if (selected.length === 0) return staged
  if (target === 'new') return [...staged, { meld: 'new', cards: [...selected] }]
  const existing = staged.find((p) => p.meld === target)
  return existing
    ? staged.map((p) => (p === existing ? { meld: target, cards: [...p.cards, ...selected] } : p))
    : [...staged, { meld: target, cards: [...selected] }]
}

/** Whether a planned play is a legal combination on its own (before the turn's other rules). */
export function stagedPlayValid(hand: cards.HandState, play: cards.Play): boolean {
  if (play.meld === 'new') return cards.analyzeMeld(play.cards) !== null
  const target = hand.melds.find((m) => m.id === play.meld)
  return !!target && cards.analyzeMeld([...target.cards, ...play.cards], target.kind) !== null
}

/** Card label for display: A 2–10 J Q K and the suit symbol. */
export const SUIT_SYMBOL: Readonly<Record<cards.Suit, string>> = { S: '♠', H: '♥', D: '♦', C: '♣' }
export const rankLabel = (rank: number): string =>
  rank === 1 ? 'A' : rank === 11 ? 'J' : rank === 12 ? 'Q' : rank === 13 ? 'K' : String(rank)

/** Runs in order (the wild where it plays, aces low or high), sets as played. */
export function displayOrder(ids: readonly number[], kind: cards.MeldKind): number[] {
  const shape = cards.analyzeMeld(ids, kind)
  if (!shape || shape.kind === 'set') return [...ids]
  const naturals = ids.filter((id) => id !== shape.wild)
  const position = new Map(naturals.map((id) => [id, cards.cardOf(id).rank]))
  const aces = naturals.filter((id) => cards.cardOf(id).rank === 1)
  if (aces.length === 2) position.set(aces[1]!, 14)
  else if (aces.length === 1 && shape.low !== 1) position.set(aces[0]!, 14)
  const sorted = [...naturals].sort((a, b) => position.get(a)! - position.get(b)!)
  if (shape.wild === null) return sorted
  for (let i = 1; i < sorted.length; i++) {
    if (position.get(sorted[i]!)! - position.get(sorted[i - 1]!)! === 2) return [...sorted.slice(0, i), shape.wild, ...sorted.slice(i)]
  }
  return shape.low! < position.get(sorted[0]!)! ? [shape.wild, ...sorted] : [...sorted, shape.wild]
}
