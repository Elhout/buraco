import { WILD_RANK, cardOf, cardPoints } from './cards'
import {
  type HandState,
  type Move,
  type Play,
  type Seat,
  type TableMeld,
  CardMoveError,
  applyMove,
  blockedThrow,
  isBuraco,
  isClean,
  teamOfSeat,
} from './engine'
import { BURACO_SIZE, analyzeMeld } from './melds'

/**
 * The computer players (practice mode, timed-out turns, simulations). Every seat plays the same
 * way, your partner included: it takes the pile whenever it may, adds to its team's
 * combinations, keeps its wild 2s for when they count (a buraco, going out), keeps clean
 * combinations clean, and does not throw cards the other team can use.
 * Every candidate is checked by the engine, so it never plays an illegal move.
 */

const legal = (s: HandState, seat: Seat, move: Move): boolean => {
  try {
    applyMove(s, seat, move)
    return true
  } catch (e) {
    if (e instanceof CardMoveError) return false
    throw e
  }
}

/** New combinations that can be made from these cards: natural runs and sets, then ones with a 2. */
export function meldCandidates(hand: readonly number[]): number[][] {
  const cards = hand.map(cardOf)
  const twos = cards.filter((c) => c.rank === WILD_RANK).map((c) => c.id)
  const out: number[][] = []
  const byRank = new Map<number, number[]>()
  for (const c of cards) if (c.rank !== WILD_RANK) byRank.set(c.rank, [...(byRank.get(c.rank) ?? []), c.id])
  for (const ids of byRank.values()) {
    if (ids.length >= 3) out.push(ids)
    else if (ids.length === 2 && twos[0] !== undefined) out.push([...ids, twos[0]])
  }
  for (const suit of ['S', 'H', 'D', 'C'] as const) {
    const ofSuit = cards.filter((c) => c.suit === suit && c.rank !== WILD_RANK)
    const byPos = new Map<number, number>()
    for (const c of ofSuit) {
      byPos.set(c.rank, c.id)
      if (c.rank === 1) byPos.set(14, c.id)
    }
    // Maximal runs of consecutive positions (3..14; low aces via position 1).
    let run: number[] = []
    for (let pos = 1; pos <= 15; pos++) {
      const id = byPos.get(pos)
      if (id !== undefined && !run.includes(id)) run.push(id)
      else {
        if (run.length >= 3) out.push(run)
        else if (run.length === 2 && twos[0] !== undefined) out.push([...run, twos[0]])
        run = id !== undefined ? [id] : []
      }
    }
  }
  return out.filter((ids) => analyzeMeld(ids) !== null)
}

function basicPlay(s: HandState, seat: Seat): Play | null {
  const team = teamOfSeat(seat)
  const hand = s.hands[seat]!
  for (const m of s.melds.filter((m) => m.team === team)) {
    for (const id of hand) {
      const play: Play = { meld: m.id, cards: [id] }
      if (legal(s, seat, { type: 'play', plays: [play] })) return play
    }
  }
  for (const cards of meldCandidates(hand)) {
    const play: Play = { meld: 'new', cards }
    if (legal(s, seat, { type: 'play', plays: [play] })) return play
  }
  return null
}

function basicDiscard(hand: readonly number[]): number {
  const cards = hand.map(cardOf)
  const useful = (c: (typeof cards)[number]): number =>
    cards.filter((o) => o.id !== c.id && (o.rank === c.rank || (o.suit === c.suit && Math.abs(o.rank - c.rank) <= 2))).length
  const ranked = [...cards].sort(
    (a, b) =>
      Number(a.rank === WILD_RANK) - Number(b.rank === WILD_RANK) ||
      useful(a) - useful(b) ||
      cardPoints(b.rank) - cardPoints(a.rank) ||
      a.id - b.id,
  )
  return ranked[0]!.id
}

const isTwo = (id: number): boolean => cardOf(id).rank === WILD_RANK
const fitsMeld = (m: TableMeld, ids: readonly number[]): boolean => analyzeMeld([...m.cards, ...ids], m.kind) !== null
const naturalAfter = (m: TableMeld, ids: readonly number[]): boolean => analyzeMeld([...m.cards, ...ids], m.kind)?.wild === null

/** The partner holds only a few cards: close to going out (or to the morto). */
const partnerNear = (s: HandState, seat: Seat): boolean => (s.hands[(seat + 2) % 4]?.length ?? 99) <= 3

/** How good a play is (higher is better); null to hold it back for now. */
function playValue(s: HandState, seat: Seat, play: Play): number | null {
  const team = teamOfSeat(seat)
  const hand = s.hands[seat]!
  const left = hand.length - play.cards.length
  const usesTwo = play.cards.some(isTwo)
  const hasBuraco = s.melds.some((m) => m.team === team && isBuraco(m))
  // Close to going out (or taking the morto), anything that empties the hand is worth it.
  const goingOut = left <= 3
  // Patience: early in the hand, a new combination of only three cards waits in the hand. It
  // shows the other team nothing and keeps every option open, while adding to the partner's
  // combinations stays fine. Over once the stock runs low, anyone is down to a few cards, the hand
  // grows big, or it can go out (in simulated hands this won about 230 points a hand).
  const early = s.stock.length > 18 && !goingOut && hand.length < 18 && !s.hands.some((h) => h.length <= 4)
  if (play.meld === 'new') {
    if (early && play.cards.length < 4) return null
    if (!usesTwo) return 20 + play.cards.length * 3
    return goingOut || hand.length >= 14 ? 6 + play.cards.length : null
  }
  const m = s.melds.find((x) => x.id === play.meld)!
  const size = m.cards.length + play.cards.length
  const clean = !m.dirtyLocked && naturalAfter(m, play.cards)
  if (usesTwo) {
    // A 2 only where it counts: finishing a buraco the team still needs, or going out.
    // Keeps a clean combination clean, unless the partner needs a buraco now to go out.
    const needNow = partnerNear(s, seat) && !hasBuraco && size >= BURACO_SIZE && !isBuraco(m)
    if (isClean(m) && m.cards.length >= 4 && !goingOut && !needNow) return null
    if (size >= BURACO_SIZE && !isBuraco(m) && !hasBuraco) return needNow ? 50 : 30
    return goingOut ? 8 : null
  }
  // Natural cards: finishing a clean buraco is the best thing on the table.
  if (size >= BURACO_SIZE && !isBuraco(m)) return clean ? 60 : 40
  // Team play: the partner could go out but the team has no buraco yet, so grow the longest one.
  const push = partnerNear(s, seat) && !hasBuraco && size >= 5 ? 20 : 0
  return 25 + (clean ? 5 : 0) + size + push
}

/**
 * Plays out the whole hand at once when every card fits (new combinations first, then onto the
 * team's own): one card at a time can't, since a single card may never leave just one behind.
 */
function goOut(s: HandState, seat: Seat): Play[] | null {
  const team = teamOfSeat(seat)
  let rest = [...s.hands[seat]!]
  const plays: Play[] = []
  for (const ids of meldCandidates(rest)) {
    if (!ids.every((id) => rest.includes(id))) continue
    plays.push({ meld: 'new', cards: ids })
    rest = rest.filter((id) => !ids.includes(id))
  }
  const adds = new Map<number, number[]>()
  for (const id of [...rest]) {
    for (const m of s.melds.filter((x) => x.team === team)) {
      const cur = adds.get(m.id) ?? []
      if (analyzeMeld([...m.cards, ...cur, id], m.kind) === null) continue
      adds.set(m.id, [...cur, id])
      rest = rest.filter((x) => x !== id)
      break
    }
  }
  if (rest.length > 0) return null
  for (const [meld, ids] of adds) plays.push({ meld, cards: ids })
  return plays.length > 0 && legal(s, seat, { type: 'play', plays }) ? plays : null
}

function bestPlay(s: HandState, seat: Seat): Play | null {
  const team = teamOfSeat(seat)
  const hand = s.hands[seat]!
  const options: Play[] = []
  for (const m of s.melds.filter((x) => x.team === team)) for (const id of hand) options.push({ meld: m.id, cards: [id] })
  for (const cards of meldCandidates(hand)) options.push({ meld: 'new', cards })
  let best: { play: Play; value: number } | null = null
  for (const play of options) {
    const value = playValue(s, seat, play)
    if (value === null || (best && value <= best.value)) continue
    if (legal(s, seat, { type: 'play', plays: [play] })) best = { play, value }
  }
  return best?.play ?? null
}

/**
 * The card to throw. It goes onto the pile the next player may take, so: never a 2; never a card
 * that finishes (or nearly finishes) a buraco for the other team, a clean one above all; nothing
 * that goes on their table or with the cards they were seen taking; else the least useful card.
 * Close to going out (or to the morto) the computer keeps what it needs and blocks less.
 */
function discardChoice(s: HandState, seat: Seat): number {
  const team = teamOfSeat(seat)
  const hand = s.hands[seat]!
  const cards = hand.map(cardOf)
  const theirs = s.melds.filter((m) => m.team !== team)
  const ours = s.melds.filter((m) => m.team === team)
  const nextSeat = (seat + 1) % 4
  const lastSeat = (seat + 3) % 4
  const block = hand.length <= 3 ? 0.3 : 1
  const useful = (c: (typeof cards)[number]): number =>
    cards.filter(
      (o) => o.id !== c.id && o.rank !== WILD_RANK && (o.rank === c.rank || (o.suit === c.suit && Math.abs(o.rank - c.rank) <= 2)),
    ).length
  // How much a card helps the other team's table: a buraco it completes costs the most.
  const feedsTable = (id: number): number => {
    let worst = 0
    for (const m of theirs) {
      if (!fitsMeld(m, [id])) continue
      const size = m.cards.length + 1
      const clean = !m.dirtyLocked && naturalAfter(m, [id])
      let cost = 300
      if (size >= BURACO_SIZE && !isBuraco(m)) cost = clean ? 3000 : 1800
      else if (size === BURACO_SIZE - 1) cost = clean ? 900 : 600
      worst = Math.max(worst, cost)
    }
    return worst
  }
  // How well a card goes with what a player was seen taking (they are likely building with them).
  const goesWith = (id: number, held: readonly number[] | undefined): number => {
    const c = cardOf(id)
    return (held ?? [])
      .map(cardOf)
      .filter((o) => o.rank !== WILD_RANK && (o.rank === c.rank || (o.suit === c.suit && Math.abs(o.rank - c.rank) <= 2))).length
  }
  const cost = (c: (typeof cards)[number]): number =>
    (c.rank === WILD_RANK ? 5000 : 0) +
    block *
      (feedsTable(c.id) + Math.min(3, goesWith(c.id, s.known?.[nextSeat])) * 150 + Math.min(3, goesWith(c.id, s.known?.[lastSeat])) * 50) +
    (ours.some((m) => fitsMeld(m, [c.id])) ? 120 : 0) +
    useful(c) * 40 -
    cardPoints(c.rank)
  // Never a card just taken from the pile (the rules refuse it), unless the hand holds nothing else.
  const fresh = cards.filter((c) => !blockedThrow(s, c.id))
  const allowed = fresh.length > 0 ? fresh : cards
  return [...allowed].sort((a, b) => cost(a) - cost(b) || a.id - b.id)[0]!.id
}

/**
 * Whether to take the discard pile. You keep every card of it without having to use the top one,
 * and more cards build more combinations and buracos, so a pile of two or more is always worth it
 * (in simulated hands this beat taking it only when the top card fits by hundreds of points a hand).
 * A single card only when it fits: swapping one card for one card would never move the hand on.
 */
function wantsPile(s: HandState, seat: Seat): boolean {
  const top = s.discard[s.discard.length - 1]
  if (top === undefined || !legal(s, seat, { type: 'take' })) return false
  if (s.discard.length >= 2) return true
  const team = teamOfSeat(seat)
  if (s.melds.some((m) => m.team === team && naturalAfter(m, [top]))) return true
  const after = applyMove(s, seat, { type: 'take' })
  return meldCandidates(after.hands[seat]!).some((ids) => ids.includes(top) && !ids.some(isTwo))
}

/** The computer's next move for the seat on turn. */
export function botMove(s: HandState, seat: Seat): Move {
  if (s.phase === 'draw') return wantsPile(s, seat) ? { type: 'take' } : { type: 'draw' }
  const out = goOut(s, seat)
  if (out) return { type: 'play', plays: out }
  const play = bestPlay(s, seat)
  if (play) return { type: 'play', plays: [play] }
  return { type: 'discard', card: discardChoice(s, seat) }
}

/** The first, greedy computer player; kept to measure the current one against. */
export function basicBotMove(s: HandState, seat: Seat): Move {
  if (s.phase === 'draw') {
    const top = s.discard[s.discard.length - 1]
    if (top !== undefined && legal(s, seat, { type: 'take' })) {
      const after = applyMove(s, seat, { type: 'take' })
      const fits = meldCandidates(after.hands[seat]!).some((ids) => ids.includes(top))
      if (fits) return { type: 'take' }
    }
    return { type: 'draw' }
  }
  const play = basicPlay(s, seat)
  if (play) return { type: 'play', plays: [play] }
  return {
    type: 'discard',
    card: basicDiscard(
      s.hands[seat]!.some((id) => !blockedThrow(s, id)) ? s.hands[seat]!.filter((id) => !blockedThrow(s, id)) : s.hands[seat]!,
    ),
  }
}
