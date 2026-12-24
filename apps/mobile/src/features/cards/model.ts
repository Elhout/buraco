import { cards } from '@buraco/shared'

/**
 * Display helpers for the card table (practice and online). The rules and the game itself live
 * in @buraco/shared (cards); nothing here decides a result.
 */
export type Seat = cards.Seat
export type CardTeam = cards.CardTeam

/** What a move can come back with: null when it was played, else why not. */
export type MoveOutcome = cards.MoveError | 'conflict' | 'failed' | 'one_card' | 'wont_fit' | 'no_combination' | 'last_card' | null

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
  'same_card',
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

/**
 * Whether these cards can still grow into a combination with more cards: all one rank (a set,
 * with at most one 2), or one suit with no rank twice (a run; the gaps can be filled later).
 */
export function couldBecomeMeld(ids: readonly number[]): boolean {
  const all = ids.map((id) => cards.cardOf(id))
  const naturals = all.filter((c) => c.rank !== 2)
  const twos = all.length - naturals.length
  if (naturals.length === 0) return true
  const first = naturals[0]!
  if (naturals.every((c) => c.rank === first.rank) && twos <= 1) return true
  // A run: one 2 may be wild, and a 2 of the run's own suit can also sit in it as a plain 2.
  const offSuitTwos = all.filter((c) => c.rank === 2 && c.suit !== first.suit).length
  if (twos > 2 || offSuitTwos > 1 || !naturals.every((c) => c.suit === first.suit)) return false
  return new Set(naturals.map((c) => c.rank)).size === naturals.length
}

/**
 * Why cards can't go where you put them, or null when they can: onto a combination on the table
 * only if it stays a combination; into a new one only if it can still become one.
 */
export function stageProblem(melds: readonly cards.TableMeld[], next: Staged, target: StageTarget): 'wont_fit' | 'no_combination' | null {
  if (typeof target === 'number') {
    const play = next.find((p) => p.meld === target)
    return play && !stagedPlayValid(melds, play) ? 'wont_fit' : null
  }
  return next.some((p) => p.meld === 'new' && !couldBecomeMeld(p.cards)) ? 'no_combination' : null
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

/** How you see your hand: grouped by suit, by value, or in the order you dragged the cards into. */
export type HandSort = 'suit' | 'rank' | 'custom'

/** Your hand in your own order: cards you have arranged first, new cards (just drawn or taken) at the end. */
export function customOrder(order: readonly number[], hand: readonly number[]): number[] {
  const held = new Set(hand)
  const kept = order.filter((id) => held.has(id))
  const known = new Set(kept)
  return [...kept, ...hand.filter((id) => !known.has(id))]
}

/** Moves cards to the place of the card at `to` (an index in `order`), keeping their own order. */
export function moveCards(order: readonly number[], ids: readonly number[], to: number): number[] {
  const moving = new Set(ids)
  const target = order[Math.max(0, Math.min(to, order.length - 1))]
  const picked = order.filter((id) => moving.has(id))
  const rest = order.filter((id) => !moving.has(id))
  if (target === undefined || picked.length === 0 || moving.has(target)) return [...order]
  // Moving right lands after the target card, moving left lands before it.
  const at = rest.indexOf(target) + (order.indexOf(picked[0]!) < to ? 1 : 0)
  return [...rest.slice(0, at), ...picked, ...rest.slice(at)]
}

/** Which card of a fanned hand (index in the hand) sits under a point (relative to the fan). */
export function fanSlot(count: number, width: number, cardWidth: number, rowHeight: number, padTop: number, x: number, y: number): number {
  if (count === 0) return 0
  const { step, rows } = fanLayout(count, width, cardWidth)
  const r = Math.max(0, Math.min(rows.length - 1, Math.floor((y - padTop) / rowHeight)))
  const row = rows[r]!
  const left = (width - (cardWidth + step * (row.length - 1))) / 2
  const i = step === 0 ? 0 : Math.round((x - left - cardWidth / 2) / step)
  return row[Math.max(0, Math.min(row.length - 1, i))]!
}

/** A team's combinations as the fitting sees them: how many cards each, and whether it shows a buraco tag. */
export interface MeldBox {
  readonly n: number
  readonly tag: boolean
}

/** How a combination's cards overlap: stacked downward (top corners show) or across (left corners show). */
export type MeldDir = 'down' | 'across'

export interface MeldFit {
  readonly w: number
  readonly h: number
  /** How much of each covered card shows. */
  readonly reveal: number
  readonly dir: MeldDir
}

/**
 * The biggest cards at which every combination fits the space without scrolling. Combinations
 * wrap into rows; each stacks downward or spreads across, whichever allows bigger cards (across
 * suits a wide, short space such as a phone turned sideways). Cards grow when there is room.
 */
export function meldFit(
  boxes: readonly MeldBox[],
  width: number,
  height: number,
  base: { readonly w: number; readonly h: number },
  space: { readonly gap: number; readonly frame: number } = { gap: 6, frame: 7 },
): MeldFit {
  const GAP = space.gap
  const FRAME = space.frame // padding and border around each combination
  const TAG = 20 // the clean / dirty buraco label under a combination
  const fits = (f: MeldFit): boolean => {
    let x = 0
    let rowH = 0
    let total = 0
    for (const b of boxes) {
      const spread = f.reveal * (b.n - 1)
      const bw = (f.dir === 'across' ? f.w + spread : f.w) + FRAME
      const bh = (f.dir === 'down' ? f.h + spread : f.h) + FRAME + (b.tag ? TAG : 0)
      if (bw > width) return false
      if (x > 0 && x + bw > width) {
        total += rowH + GAP
        x = 0
        rowH = 0
      }
      x += bw + GAP
      rowH = Math.max(rowH, bh)
    }
    // A few pixels spare for the area's bottom padding and rounding.
    return total + rowH <= height - 6
  }
  const at = (s: number, dir: MeldDir, tight = 1, floor = 6): MeldFit => {
    const w = Math.round(base.w * s)
    const h = Math.round(base.h * s)
    // Enough of each covered card to read it: stacked downward, a one-line label (rank and suit in
    // the suit's colour) sits on each covered card, so a strip of about a seventh of the height does.
    const reveal = Math.max(floor, Math.round((dir === 'down' ? Math.max(12, h * 0.15) : w * 0.3) * tight))
    return { w, h, reveal, dir }
  }
  // Columns running down, as on a real table; laid across only when columns cannot fit.
  const best = (dir: MeldDir): MeldFit | null => {
    for (let s = 1.5; s >= 0.6; s -= 0.05) {
      const f = at(s, dir)
      if (fits(f)) return f
    }
    return null
  }
  const down = best('down')
  if (down) return down
  const across = best('across')
  if (across) return across
  // Still too many: overlap tighter, then smaller still. Past that the area scrolls.
  for (const s of [0.6, 0.5, 0.45]) {
    for (let tight = 0.8; tight >= 0.4; tight -= 0.05) {
      for (const dir of ['down', 'across'] as const) {
        const f = at(s, dir, tight)
        if (fits(f)) return f
      }
    }
  }
  // Tiny screens: smaller cards with just the corner index showing.
  for (const s of [0.4, 0.35]) {
    for (const dir of ['down', 'across'] as const) {
      const f = at(s, dir, 0.4, 4)
      if (fits(f)) return f
    }
  }
  return at(0.35, 'down', 0.4, 4)
}

/** Whole seconds left before a deadline (ISO time), never below zero. */
export const secondsLeft = (deadline: string, now: number): number => Math.max(0, Math.ceil((Date.parse(deadline) - now) / 1000))

/** Cards that arrived in your hand since you last looked (what you drew, took or the morto). A new deal is told apart by its hand number. */
export function arrivedCards(before: readonly number[], after: readonly number[]): number[] {
  if (before.length === 0) return []
  const had = new Set(before)
  return after.filter((id) => !had.has(id))
}

/**
 * How the discard pile spreads across the space it has: every card when they fit (the newest on
 * top, at the end), otherwise the newest that fit at the tightest overlap.
 */
export function pileSpread(count: number, width: number, cardWidth: number): { step: number; shown: number } {
  const MAX_STEP = 22
  const MIN_STEP = 9
  if (count <= 1) return { step: 0, shown: count }
  const room = Math.max(0, width - cardWidth)
  const step = Math.min(MAX_STEP, room / (count - 1))
  if (step >= MIN_STEP) return { step, shown: count }
  return { step: MIN_STEP, shown: Math.min(count, Math.floor(room / MIN_STEP) + 1) }
}

/** A small fixed tilt and nudge per card, so the pile looks thrown rather than stacked. */
export const pileJitter = (id: number): { rotate: number; dy: number } => ({ rotate: ((id * 37) % 11) - 5, dy: ((id * 13) % 5) - 2 })

/** Index of the first frame of the hand before / after frame i (a new hand starts when handNo changes). */
export function handStart(frames: readonly { readonly view: { readonly handNo: number } }[], i: number, dir: -1 | 1): number {
  const handOf = (k: number) => frames[k]?.view.handNo ?? 0
  if (dir === 1) {
    let k = i
    while (k < frames.length - 1 && handOf(k) === handOf(i)) k++
    return k
  }
  // Back: to the start of this hand, or of the previous one when already at the start.
  let k = i
  while (k > 0 && handOf(k - 1) === handOf(i)) k--
  if (k === i && k > 0) {
    k--
    while (k > 0 && handOf(k - 1) === handOf(k)) k--
  }
  return k
}

/** How long a "took a screenshot" notice stays on the table. */
export const SCREENSHOT_NOTICE_MS = 6000

export interface ScreenshotNotice {
  readonly id: number
  readonly userId: string
}

/** The newest notice that came in after the table was opened (`known` is the newest one seen before, or already shown). */
export const newestSince = (rows: readonly ScreenshotNotice[], known: number): ScreenshotNotice | null => {
  const newest = rows.reduce<ScreenshotNotice | null>((best, r) => (best === null || r.id > best.id ? r : best), null)
  return newest && newest.id > known ? newest : null
}
