import { WILD_RANK, cardOf, cardPoints } from './cards'
import { type HandState, type Move, type Play, type Seat, CardMoveError, applyMove, teamOfSeat } from './engine'
import { analyzeMeld } from './melds'

/**
 * A simple computer player: practice mode and engine simulations. Greedy, not clever: takes the
 * pile when its top card fits, lays down whatever it can, discards its least useful card.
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

function bestPlay(s: HandState, seat: Seat): Play | null {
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

function discardChoice(hand: readonly number[]): number {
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

/** The bot's next move for the seat on turn. */
export function botMove(s: HandState, seat: Seat): Move {
  if (s.phase === 'draw') {
    const top = s.discard[s.discard.length - 1]
    if (top !== undefined && legal(s, seat, { type: 'take' })) {
      const after = applyMove(s, seat, { type: 'take' })
      const fits = meldCandidates(after.hands[seat]!).some((ids) => ids.includes(top))
      if (fits) return { type: 'take' }
    }
    return { type: 'draw' }
  }
  const play = bestPlay(s, seat)
  if (play) return { type: 'play', plays: [play] }
  return { type: 'discard', card: discardChoice(s.hands[seat]!) }
}
