import { cards } from '@buraco/shared'

/**
 * Display helpers for the card table (practice and online). The rules and the game itself live
 * in @buraco/shared (cards); nothing here decides a result.
 */
export type Seat = cards.Seat
export type CardTeam = cards.CardTeam

/** What a move can come back with: null when it was played, else why not. */
export type MoveOutcome = cards.MoveError | 'conflict' | 'failed' | 'one_card' | null

const MOVE_ERRORS = new Set<string>([
  'hand_over',
  'not_your_turn',
  'draw_first',
  'already_drew',
  'discard_empty',
  'makart',
  'not_in_hand',
  'invalid_meld',
  'not_your_meld',
  'keep_two_cards',
  'need_buraco',
  'empty_play',
] satisfies cards.MoveError[])

/** What the server said went wrong, as a code the table screen can explain. */
export function outcomeOf(code: string | null): Exclude<MoveOutcome, null> {
  if (code && MOVE_ERRORS.has(code)) return code as cards.MoveError
  if (code === 'conflict' || code === 'already_started' || code === 'table_closed') return 'conflict'
  return 'failed'
}

/** Seats as seen from yours: your left, your partner opposite, your right. */
export const relativeSeat = (me: Seat, offset: 1 | 2 | 3): Seat => ((me + offset) % 4) as Seat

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

/** Where planned cards go: a new combination, one of your team's combinations (by id), or a new one you are still building (by its index in the plan). */
export type StageTarget = 'new' | number | { readonly planned: number }

/** Adds cards to the plan (cards already planned elsewhere move). */
export function stage(staged: Staged, target: StageTarget, selected: readonly number[]): Staged {
  if (selected.length === 0) return staged
  const moving = new Set(selected)
  const keep = (p: cards.Play): cards.Play => ({ ...p, cards: p.cards.filter((id) => !moving.has(id)) })
  if (target === 'new') return [...staged.map(keep), { meld: 'new' as const, cards: [...selected] }].filter((p) => p.cards.length > 0)
  if (typeof target === 'object') {
    const into = staged[target.planned]
    if (!into || into.meld !== 'new') return staged
    return staged
      .map((p) => (p === into ? { meld: 'new' as const, cards: [...keep(p).cards, ...selected] } : keep(p)))
      .filter((p) => p.cards.length > 0)
  }
  const existing = staged.find((p) => p.meld === target)
  const next = existing
    ? staged.map((p) => (p === existing ? { meld: target, cards: [...keep(p).cards, ...selected] } : keep(p)))
    : [...staged.map(keep), { meld: target, cards: [...selected] }]
  return next.filter((p) => p.cards.length > 0)
}

/** Fan layout for your hand: how far apart the cards sit, and whether they need two rows. */
export function fanLayout(count: number, width: number, cardWidth: number): { step: number; rows: number[][] } {
  const MAX_STEP = cardWidth * 0.66
  const MIN_STEP = 17
  const fit = (n: number): number => (n <= 1 ? 0 : Math.min(MAX_STEP, (width - cardWidth) / (n - 1)))
  const indices = Array.from({ length: count }, (_, i) => i)
  if (fit(count) >= MIN_STEP) return { step: fit(count), rows: [indices] }
  const half = Math.ceil(count / 2)
  return { step: fit(half), rows: [indices.slice(0, half), indices.slice(half)] }
}

/** Whether a planned play is a legal combination on its own (before the turn's other rules). */
export function stagedPlayValid(melds: readonly cards.TableMeld[], play: cards.Play): boolean {
  if (play.meld === 'new') return cards.analyzeMeld(play.cards) !== null
  const target = melds.find((m) => m.id === play.meld)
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
