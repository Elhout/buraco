import { cards } from '@buraco/shared'
import { arrivedCards } from './model'

/**
 * What moves on the table between two moments, worked out from what changed (not from who tapped
 * what), so practice, online tables, watching and replays all animate the same way and a skipped
 * update never plays a stale move. Pure: the table turns the result into flying cards and sounds.
 */
export type Seat = cards.Seat

/** A place on the table a card can fly from or to. */
export type Anchor =
  | { readonly at: 'stock' }
  | { readonly at: 'pile' }
  | { readonly at: 'morto' }
  | { readonly at: 'seat'; readonly seat: Seat }
  | { readonly at: 'meld'; readonly meld: number; readonly team: cards.CardTeam }

export interface Flight {
  readonly from: Anchor
  readonly to: Anchor
  /** The card shown, or null for a card that stays face down. */
  readonly card: number | null
  /** Starts face down and turns face up on the way. */
  readonly flip: boolean
  readonly delay: number
  readonly duration: number
}

export const SOUND_NAMES = [
  'deal',
  'draw',
  'place',
  'meld',
  'take',
  'morto',
  'buracoClean',
  'buracoDirty',
  'yourTurn',
  'handWon',
  'handLost',
  'gameOver',
] as const
export type SoundName = (typeof SOUND_NAMES)[number]

export interface MotionPlan {
  readonly flights: readonly Flight[]
  readonly sounds: readonly { readonly name: SoundName; readonly delay: number }[]
  /** Cards that appear where they land only once their flight gets there: card → wait in ms. */
  readonly arrive: ReadonlyMap<number, number>
}

/** One moment of the table. */
export interface TableMoment {
  readonly view: cards.TableView
  /** Every hand that is visible face up: one seat at a table, all four in a replay. */
  readonly hands: Readonly<Partial<Record<Seat, readonly number[]>>>
  /** Cards already shown on the table as a plan (your own unfinished combinations). */
  readonly staged?: ReadonlySet<number>
}

export interface MotionOptions {
  /** The seat the table is seen from; null for a replay (nobody's turn sound, no won or lost). */
  readonly me: Seat | null
  /** Someone watching hears no "your turn". */
  readonly watching?: boolean
}

export const NO_MOTION: MotionPlan = { flights: [], sounds: [], arrive: new Map() }

/** How long one card takes to cross the table. */
export const FLY_MS = 200
const DEAL_STEP_MS = 45
const DEAL_ROUNDS = 3
const STAGGER_MS = 35
/** At most this many cards fly for one move (a big pile sweeps in as a handful). */
const MAX_FLIGHTS = 8

const seatAt = (seat: Seat): Anchor => ({ at: 'seat', seat })
const count = (flags: readonly boolean[]): number => flags.filter(Boolean).length
const meldCards = (view: cards.TableView): number => view.melds.reduce((n, m) => n + m.cards.length, 0)

/** Whether anything a move changes is different (the same move text can repeat: "drew a card"). */
const moved = (a: cards.TableView, b: cards.TableView): boolean =>
  a.stockCount !== b.stockCount ||
  a.discard.length !== b.discard.length ||
  a.discard[a.discard.length - 1] !== b.discard[b.discard.length - 1] ||
  meldCards(a) !== meldCards(b) ||
  a.handCounts.some((n, i) => n !== b.handCounts[i]) ||
  count(a.mortos) !== count(b.mortos)

const isDeal = (prev: cards.TableView | null, next: cards.TableView): boolean =>
  next.phase !== 'over' &&
  next.lastMove === null &&
  next.melds.length === 0 &&
  (prev === null || prev.handNo !== next.handNo || prev.phase === 'over' || prev.lastMove !== null)

/** The deal: a few rounds of cards from the stock to every seat, and your hand filling card by card. */
function dealPlan(next: TableMoment, o: MotionOptions): MotionPlan {
  const flights: Flight[] = []
  const first = ((next.view.dealer + 1) % 4) as Seat
  for (let round = 0; round < DEAL_ROUNDS; round++) {
    for (let k = 0; k < 4; k++) {
      flights.push({
        from: { at: 'stock' },
        to: seatAt(((first + k) % 4) as Seat),
        card: null,
        flip: false,
        delay: (round * 4 + k) * DEAL_STEP_MS,
        duration: FLY_MS,
      })
    }
  }
  const dealt = DEAL_ROUNDS * 4 * DEAL_STEP_MS + FLY_MS
  const arrive = new Map<number, number>()
  for (const hand of Object.values(next.hands)) {
    const n = hand?.length ?? 0
    hand?.forEach((id, i) => arrive.set(id, Math.round(FLY_MS * 0.6 + (i * (dealt - FLY_MS)) / Math.max(1, n - 1))))
  }
  const sounds: MotionPlan['sounds'][number][] = [{ name: 'deal', delay: 0 }]
  if (o.me !== null && !o.watching && next.view.turn === o.me) sounds.push({ name: 'yourTurn', delay: dealt + 150 })
  return { flights, sounds, arrive }
}

/**
 * The flights and sounds that take the table from `prev` to `next`. Nothing on the first look at a
 * table already under way, and nothing when nothing moved.
 */
export function planMotion(prev: TableMoment | null, next: TableMoment, o: MotionOptions): MotionPlan {
  const v = next.view
  if (isDeal(prev?.view ?? null, v)) return dealPlan(next, o)
  if (!prev) return NO_MOTION
  const p = prev.view
  const last = v.lastMove
  const flights: Flight[] = []
  const sounds: { name: SoundName; delay: number }[] = []
  const arrive = new Map<number, number>()
  const fly = (from: Anchor, to: Anchor, card: number | null, flip: boolean, delay: number): void => {
    if (flights.length >= MAX_FLIGHTS * 2) return
    flights.push({ from, to, card, flip, delay, duration: FLY_MS })
  }

  if (last && p.handNo === v.handNo && moved(p, v)) {
    const seat = last.seat
    const shown = next.hands[seat]
    const before = prev.hands[seat]
    // What that seat got, when its hand is face up here.
    const got = shown && before ? arrivedCards(before, shown) : []
    const lands = (ids: readonly number[], from: Anchor, flip: boolean, start: number): void => {
      const few = ids.slice(-MAX_FLIGHTS)
      few.forEach((id, i) => {
        fly(from, seatAt(seat), id, flip, start + i * STAGGER_MS)
        arrive.set(id, start + i * STAGGER_MS + FLY_MS)
      })
      // The rest of a big pile simply follows the handful.
      for (const id of ids.slice(0, -MAX_FLIGHTS)) arrive.set(id, start + FLY_MS)
    }
    const mortoLeft = count(p.mortos) - count(v.mortos)
    const mortoToHand = mortoLeft > 0 && (p.mortoTaken.A !== v.mortoTaken.A || p.mortoTaken.B !== v.mortoTaken.B)

    switch (last.type) {
      case 'draw': {
        // An empty stock is first refilled from a morto.
        if (mortoLeft > 0 && !mortoToHand) for (let i = 0; i < 3; i++) fly({ at: 'morto' }, { at: 'stock' }, null, false, i * STAGGER_MS)
        if (got.length > 0) lands(got.slice(-1), { at: 'stock' }, true, 0)
        else fly({ at: 'stock' }, seatAt(seat), null, false, 0)
        sounds.push({ name: 'draw', delay: 0 })
        break
      }
      case 'take': {
        const taken = p.discard.filter((id) => !v.discard.includes(id))
        if (shown) lands(taken, { at: 'pile' }, false, 0)
        else taken.slice(-MAX_FLIGHTS).forEach((id, i) => fly({ at: 'pile' }, seatAt(seat), id, false, i * STAGGER_MS))
        sounds.push({ name: 'take', delay: 0 })
        break
      }
      case 'play': {
        const team = cards.teamOfSeat(seat)
        let k = 0
        let newBuraco: cards.TableMeld | null = null
        for (const m of v.melds) {
          const old = p.melds.find((x) => x.id === m.id)
          const had = new Set(old?.cards ?? [])
          for (const id of m.cards) {
            if (had.has(id)) continue
            // Your own planned cards already lie there: nothing flies, nothing waits.
            if (prev.staged?.has(id)) continue
            const delay = k++ * STAGGER_MS
            if (k <= MAX_FLIGHTS) fly(seatAt(seat), { at: 'meld', meld: m.id, team }, id, !before, delay)
            arrive.set(id, Math.min(delay, MAX_FLIGHTS * STAGGER_MS) + FLY_MS)
          }
          if (cards.isBuraco(m) && !(old && cards.isBuraco(old))) newBuraco = m
        }
        sounds.push({ name: 'meld', delay: 0 })
        if (newBuraco) sounds.push({ name: cards.isClean(newBuraco) ? 'buracoClean' : 'buracoDirty', delay: FLY_MS + 60 })
        if (mortoToHand) {
          // On the fly: the morto comes to that seat once the cards are down.
          const start = FLY_MS + 80
          if (got.length > 0) lands(got, { at: 'morto' }, true, start)
          else for (let i = 0; i < 5; i++) fly({ at: 'morto' }, seatAt(seat), null, false, start + i * STAGGER_MS)
          sounds.push({ name: 'morto', delay: start + (newBuraco ? 500 : 0) })
        }
        break
      }
      case 'discard': {
        if (v.discard[v.discard.length - 1] === last.card) {
          fly(seatAt(seat), { at: 'pile' }, last.card, !before, 0)
          arrive.set(last.card, FLY_MS)
        }
        sounds.push({ name: 'place', delay: FLY_MS - 60 })
        break
      }
    }
  }

  // The hand or the game just ended.
  if (p.phase !== 'over' && v.phase === 'over') {
    const r = v.results[v.results.length - 1]
    const after = FLY_MS + 240
    if (v.winner) sounds.push({ name: 'gameOver', delay: after })
    else if (r && o.me !== null) {
      const mine = cards.teamOfSeat(o.me)
      const theirs: cards.CardTeam = mine === 'A' ? 'B' : 'A'
      const net = (team: cards.CardTeam): number => r.score[team].total + r.minimumPenalty[team]
      sounds.push({ name: net(mine) >= net(theirs) ? 'handWon' : 'handLost', delay: after })
    } else sounds.push({ name: 'handWon', delay: after })
  }

  // The turn came round to you.
  if (
    o.me !== null &&
    !o.watching &&
    v.phase === 'draw' &&
    v.turn === o.me &&
    !(p.phase !== 'over' && p.turn === o.me && p.handNo === v.handNo)
  ) {
    sounds.push({ name: 'yourTurn', delay: FLY_MS + 120 })
  }

  if (flights.length === 0 && sounds.length === 0 && arrive.size === 0) return NO_MOTION
  return { flights, sounds, arrive }
}

/**
 * Whether the hand you hold and the table agree (online they arrive separately): the table waits
 * for both before it animates, so a card never flies before it is known.
 */
export const momentSettled = (view: cards.TableView, seat: Seat, hand: readonly number[]): boolean =>
  view.handCounts[seat] === undefined || view.handCounts[seat] === hand.length

/** Where card `index` of a hand sits in its fan, from the fan's own corner. */
export function fanPoint(
  layout: { readonly step: number; readonly rows: readonly (readonly number[])[] },
  index: number,
  width: number,
  cardWidth: number,
  rowHeight: number,
  padTop: number,
): { x: number; y: number } {
  for (let r = 0; r < layout.rows.length; r++) {
    const row = layout.rows[r]!
    const i = row.indexOf(index)
    if (i >= 0) return { x: (width - (cardWidth + layout.step * (row.length - 1))) / 2 + i * layout.step, y: padTop + r * rowHeight }
  }
  return { x: (width - cardWidth) / 2, y: padTop }
}
