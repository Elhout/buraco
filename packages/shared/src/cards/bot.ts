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
  teamOfSeat,
} from './engine'
import { BURACO_SIZE, type MeldKind, analyzeMeld } from './melds'

/**
 * The computer players (practice mode, timed-out turns, simulations). Every seat plays the same
 * way, your partner included, and sees only what a player at the table sees: its own cards, the
 * table, the open pile, how many cards the others hold and what they were seen taking.
 *
 * Each turn it weighs whole plans (which combinations to lay down or add to, and which card to
 * throw) with one yardstick, roughly "points this is worth to my team by the end of the hand":
 * - the table: card points, buracos (clean above dirty), how close each combination is to one,
 *   and above all the team's first buraco, which opens the way to the morto;
 * - the hand: pairs and neighbours that can still become combinations, wild 2s kept for later,
 *   minus what the cards would cost if the hand ended now (the other team about to close, the
 *   stock running out);
 * - going out (the morto, then closing): worth more the fewer cards stand in the way, so near
 *   the end it sheds those cards, keeps the ones with the most ways out, and uses its 2s;
 * - the throw: what the card is worth to the next player (their table, the cards they took).
 * The pile is taken when the plan with it beats the plan with an unknown card from the stock,
 * counting that a pile left behind goes to the next player: cards are worth a lot early in a
 * hand, little to a player about to go out, and less than nothing when the hand is about to end.
 * Every move is checked by the engine before it is returned, so it never plays an illegal move.
 * Nothing is random: the same table always gets the same move.
 */

/** What the computer player weighs. Only simulations change these (see `createBot`). */
export interface BotWeights {
  /** A buraco, as scored. */
  readonly clean: number
  readonly dirty: number
  /** How much a combination of 0..6 cards is worth towards a buraco: clean, and with a wild 2 in it. */
  readonly towardsClean: readonly number[]
  readonly towardsDirty: readonly number[]
  /** Sets against runs, towards a buraco. */
  readonly sets: number
  /** The team's first buraco: it opens the way to the morto and to closing. */
  readonly first: number
  /** Taking a morto. */
  readonly morto: number
  /** Going out is worth this much less for each card still in the way. */
  readonly race: number
  /** A wild 2 kept in hand. */
  readonly wild: number
  /** Part of a card's points it is still expected to earn from the hand. */
  readonly keep: number
  /** Part of a card's points lost if the hand ends with it in hand. */
  readonly stuck: number
  /** An unknown card from the stock. */
  readonly stock: number
  /** A stock card that goes straight onto the team's table. */
  readonly stockFit: number
  /** How much of a pile left behind counts as a gift to the next player. */
  readonly gift: number
  /** Giving the next player a wild 2. */
  readonly wildDanger: number
  /** Giving the next player a card for their table. */
  readonly feed: number
  /** A card that goes with what the next player was seen taking. */
  readonly known: number
  /** How much pairs and neighbours in hand count. */
  readonly link: number
}

export const BOT_WEIGHTS: BotWeights = {
  clean: 200,
  dirty: 100,
  towardsClean: [0, 0, 0, 14, 30, 60, 110],
  towardsDirty: [0, 0, 0, 8, 16, 34, 60],
  sets: 0.85,
  first: 150,
  morto: 500,
  race: 0.6,
  wild: 45,
  keep: 0.45,
  stuck: 1.4,
  stock: 3,
  stockFit: 25,
  gift: 3,
  wildDanger: 50,
  feed: 10,
  known: 25,
  link: 0.6,
}

const rankOf = (id: number): number => (id % 13) + 1
const suitOf = (id: number): number => Math.floor((id % 52) / 13)
const typeOf = (id: number): number => id % 52
const isTwo = (id: number): boolean => id % 13 === WILD_RANK - 1
const points = (id: number): number => cardPoints(rankOf(id))
const SUIT_INDEX = { S: 0, H: 1, D: 2, C: 3 } as const
/** How far a combination of 0..7 cards is towards the team's first buraco. */
const FIRST_STEPS = [0, 0, 0, 0.1, 0.2, 0.4, 0.65, 1]
/** What a card thrown straight after drawing it is worth to the next player, more or less. */
const STOCK_DANGER = 3
/** A fair guess at going out within a turn or two with no card in the way (when the cards are not counted). */
const NEXT_TURN = 0.3
/** Average points of a card nobody has seen. */
const UNSEEN_POINTS = 8.5

const legal = (s: HandState, seat: Seat, move: Move): boolean => {
  try {
    applyMove(s, seat, move)
    return true
  } catch (e) {
    if (e instanceof CardMoveError) return false
    throw e
  }
}

/** Two cards that can sit in one combination: same rank, or same suit at most two apart (ace low or high). */
function linked(a: number, b: number): 0 | 1 | 2 | 3 {
  const ra = rankOf(a)
  const rb = rankOf(b)
  if (ra === WILD_RANK || rb === WILD_RANK) return 0
  if (ra === rb) return 3
  if (suitOf(a) !== suitOf(b)) return 0
  let d = Math.abs(ra - rb)
  if (ra === 1 || rb === 1) d = Math.min(d, 14 - Math.max(ra, rb))
  return d === 1 ? 1 : d === 2 ? 2 : 0
}

/** A combination while a turn is being planned: the cards on the table plus what this plan adds. */
interface Work {
  /** The table combination's id; null for one this plan would lay down. */
  readonly id: number | null
  readonly kind: MeldKind
  /** Runs: the suit (0..3). Sets: the rank. */
  readonly key: number
  cards: number[]
  added: number[]
  /** Holds a 2 playing wild. */
  wild: boolean
  readonly dirtyLocked: boolean
  /** What it was worth before this plan. */
  readonly was: number
}

function createBotImpl(w: BotWeights): (s: HandState, seat: Seat) => Move {
  const meldValue = (kind: MeldKind, size: number, dirty: boolean): number => {
    if (size >= BURACO_SIZE) return dirty ? w.dirty : w.clean
    return ((dirty ? w.towardsDirty : w.towardsClean)[size] ?? 0) * (kind === 'set' ? w.sets : 1)
  }
  const workValue = (m: Work): number => meldValue(m.kind, m.cards.length, m.dirtyLocked || m.wild)

  const toWork = (m: TableMeld): Work => {
    const shape = analyzeMeld(m.cards, m.kind)
    const wild = shape !== null && shape.wild !== null
    const key = m.kind === 'run' ? SUIT_INDEX[shape?.suit ?? 'S'] : (shape?.rank ?? 0)
    return {
      id: m.id,
      kind: m.kind,
      key,
      cards: [...m.cards],
      added: [],
      wild,
      dirtyLocked: m.dirtyLocked,
      was: meldValue(m.kind, m.cards.length, m.dirtyLocked || wild),
    }
  }
  const cloneWorks = (works: readonly Work[]): Work[] => works.map((m) => ({ ...m, cards: [...m.cards], added: [...m.added] }))

  /** Adds a card to a combination if the rules allow: as a natural card, or (a 2) as its wild. */
  const tryAdd = (m: Work, id: number, asWild: boolean): boolean => {
    if (asWild) {
      if (m.wild) return false
    } else if (m.kind === 'run' ? suitOf(id) !== m.key : rankOf(id) !== m.key) return false
    const shape = analyzeMeld([...m.cards, id], m.kind)
    if (!shape) return false
    if (!asWild && shape.wild === id) return false
    m.cards.push(id)
    m.added.push(id)
    m.wild = shape.wild !== null
    return true
  }
  const fitsNatural = (m: Work, id: number): boolean => {
    if (m.kind === 'run' ? suitOf(id) !== m.key : rankOf(id) !== m.key) return false
    const shape = analyzeMeld([...m.cards, id], m.kind)
    return shape !== null && shape.wild !== id
  }

  /** Natural cards onto the table, the combination nearest a buraco first; again while anything moves. */
  const addNaturals = (works: Work[], rest: number[]): void => {
    let moved = true
    while (moved) {
      moved = false
      for (let i = 0; i < rest.length; i++) {
        const id = rest[i]!
        if (isTwo(id)) continue
        const order = works
          .filter((m) => (m.kind === 'run' ? suitOf(id) === m.key : rankOf(id) === m.key))
          .sort((a, b) => preference(b) - preference(a))
        for (const m of order) {
          if (!tryAdd(m, id, false)) continue
          rest.splice(i--, 1)
          moved = true
          break
        }
      }
    }
  }
  const preference = (m: Work): number =>
    (m.cards.length >= BURACO_SIZE ? 0 : m.cards.length * 4) + (m.wild ? 0 : 2) + (m.kind === 'run' ? 1 : 0)

  const newWork = (ids: number[]): Work | null => {
    const shape = analyzeMeld(ids)
    if (!shape) return null
    const key = shape.kind === 'run' ? SUIT_INDEX[shape.suit!] : shape.rank!
    return { id: null, kind: shape.kind, key, cards: [...ids], added: [...ids], wild: shape.wild !== null, dirtyLocked: false, was: 0 }
  }
  const takeFrom = (rest: number[], ids: readonly number[]): void => {
    for (const id of ids) rest.splice(rest.indexOf(id), 1)
  }

  /** New natural runs out of the hand, the longest first (a suited 2 may sit in its own place). */
  const layRuns = (works: Work[], rest: number[], min: number): void => {
    for (let suit = 0; suit < 4; suit++) {
      for (let guard = 0; guard < 4; guard++) {
        // One card per position 1..14 (14 is the high ace).
        const at: (number | undefined)[] = new Array(15).fill(undefined)
        let aces = 0
        for (const id of rest) {
          if (suitOf(id) !== suit) continue
          const r = rankOf(id)
          if (r === 1) {
            aces++
            if (at[14] === undefined) at[14] = id
            else at[1] = id
          } else if (at[r] === undefined) at[r] = id
        }
        // A lone ace can also be low.
        if (aces === 1 && at[2] !== undefined && at[3] !== undefined && at[13] === undefined) {
          at[1] = at[14]
          at[14] = undefined
        }
        let best: number[] = []
        let run: number[] = []
        for (let pos = 1; pos <= 15; pos++) {
          const id = pos <= 14 ? at[pos] : undefined
          if (id !== undefined) run.push(id)
          else {
            if (run.length > best.length) best = run
            run = []
          }
        }
        if (best.length < min) break
        const made = newWork(best)
        if (!made || made.wild) break
        works.push(made)
        takeFrom(rest, best)
      }
    }
  }

  /** New natural sets out of the hand. */
  const laySets = (works: Work[], rest: number[], min: number): void => {
    for (let rank = 1; rank <= 13; rank++) {
      if (rank === WILD_RANK) continue
      const ids = rest.filter((id) => rankOf(id) === rank)
      if (ids.length < Math.max(3, min)) continue
      const made = newWork(ids)
      if (!made) continue
      works.push(made)
      takeFrom(rest, ids)
    }
  }

  /** A 2 that finishes a buraco (in its own place if it can, else as the wild card), or brings the first one nearer. */
  const wildsToBuraco = (works: Work[], rest: number[]): void => {
    const from = works.some((m) => m.cards.length >= BURACO_SIZE) ? BURACO_SIZE - 1 : BURACO_SIZE - 2
    for (let i = 0; i < rest.length; i++) {
      const id = rest[i]!
      if (!isTwo(id)) continue
      const six = works.filter((m) => m.cards.length >= from && m.cards.length < BURACO_SIZE).sort((a, b) => preference(b) - preference(a))
      const target = six.find((m) => tryAdd(m, id, false)) ?? six.find((m) => tryAdd(m, id, true))
      if (target) rest.splice(i--, 1)
    }
  }

  /** Every 2 put to work: a pair plus a 2, a gap a 2 bridges, else onto the longest combination. */
  const wildsAnywhere = (works: Work[], rest: number[]): void => {
    for (let guard = 0; guard < 8; guard++) {
      const two = rest.find(isTwo)
      if (two === undefined) return
      // Onto the table where a card in hand then follows it.
      let placed = false
      const open = works.filter((m) => !m.wild).sort((a, b) => preference(b) - preference(a))
      for (const m of open) {
        if (m.kind !== 'run') continue
        const follower = rest.find((id) => !isTwo(id) && suitOf(id) === m.key && analyzeMeld([...m.cards, two, id], 'run') !== null)
        if (follower === undefined || !tryAdd(m, two, true)) continue
        placed = true
        break
      }
      if (!placed) {
        // A pair from the hand with the 2.
        let pair: [number, number] | null = null
        let rankBest = 9
        for (let i = 0; i < rest.length; i++) {
          for (let j = i + 1; j < rest.length; j++) {
            const kind = linked(rest[i]!, rest[j]!)
            if (kind !== 0 && kind < rankBest && analyzeMeld([rest[i]!, rest[j]!, two]) !== null) {
              pair = [rest[i]!, rest[j]!]
              rankBest = kind
            }
          }
        }
        if (pair) {
          const made = newWork([pair[0], pair[1], two])
          if (made) {
            works.push(made)
            takeFrom(rest, pair)
            placed = true
          }
        }
      }
      if (!placed) {
        // Where it costs least: a short combination before one that is nearly a clean buraco.
        const cost = (m: Work): number => workValue(m) - meldValue(m.kind, m.cards.length + 1, true)
        const cheap = [...open].sort((a, b) => cost(a) - cost(b))
        placed = works.some((m) => tryAdd(m, two, false)) || cheap.some((m) => tryAdd(m, two, true))
      }
      if (!placed) return
      rest.splice(rest.indexOf(two), 1)
      addNaturals(works, rest)
    }
  }

  interface Option {
    /** Smallest new combination to lay down; 0 for none. */
    readonly fresh: number
    readonly setsFirst: boolean
    /** 0: keep the 2s; 1: a 2 only to finish a buraco; 2: every 2. */
    readonly wild: 0 | 1 | 2
    readonly adds: boolean
  }
  const OPTIONS: readonly Option[] = [
    { fresh: 0, setsFirst: false, wild: 0, adds: false },
    { fresh: 0, setsFirst: false, wild: 0, adds: true },
    { fresh: 3, setsFirst: false, wild: 0, adds: true },
    { fresh: 3, setsFirst: true, wild: 0, adds: true },
    { fresh: 4, setsFirst: false, wild: 0, adds: true },
    { fresh: 0, setsFirst: false, wild: 1, adds: true },
    { fresh: 3, setsFirst: false, wild: 1, adds: true },
    { fresh: 3, setsFirst: false, wild: 2, adds: true },
    { fresh: 3, setsFirst: true, wild: 2, adds: true },
  ]
  const ALL_IN: readonly Option[] = [OPTIONS[7]!, OPTIONS[8]!]

  const layDown = (table: readonly Work[], hand: readonly number[], o: Option): { works: Work[]; rest: number[] } => {
    const works = cloneWorks(table)
    const rest = [...hand]
    if (!o.adds) return { works, rest }
    addNaturals(works, rest)
    if (o.fresh > 0) {
      if (o.setsFirst) laySets(works, rest, o.fresh)
      layRuns(works, rest, o.fresh)
      if (!o.setsFirst) laySets(works, rest, o.fresh)
      addNaturals(works, rest)
    }
    if (o.wild >= 1) {
      wildsToBuraco(works, rest)
      addNaturals(works, rest)
    }
    if (o.wild === 2) wildsAnywhere(works, rest)
    return { works, rest }
  }

  /** Takes one card (or one new combination of three) back into the hand: a play may not leave a single card. */
  const takeBack = (works: Work[], rest: number[]): boolean => {
    let best: { m: Work; whole: boolean; loss: number } | null = null
    for (const m of works) {
      if (m.added.length === 0) continue
      const last = m.added[m.added.length - 1]!
      const without = m.cards.filter((id) => id !== last)
      const shape = m.id !== null && m.added.length === 1 ? true : without.length >= 3 && analyzeMeld(without, m.kind) !== null
      const whole = !shape
      if (whole && m.id !== null) continue
      const after = whole ? 0 : meldValue(m.kind, without.length, m.dirtyLocked || m.wild)
      const loss = workValue(m) - after + (whole ? m.cards.reduce((n, id) => n + points(id), 0) : points(last))
      if (!best || loss < best.loss) best = { m, whole, loss }
    }
    if (!best) return false
    const { m } = best
    if (best.whole) {
      rest.push(...m.cards)
      works.splice(works.indexOf(m), 1)
    } else {
      const last = m.added.pop()!
      m.cards.splice(m.cards.indexOf(last), 1)
      m.wild = analyzeMeld(m.cards, m.kind)?.wild != null
      rest.push(last)
    }
    return true
  }

  /**
   * How likely the hand ends before a player of this team plays again, cards still in hand: the
   * other team closing, or the stock running out.
   */
  const endRisk = (s: HandState, team: 'A' | 'B'): number => {
    const mortosLeft = s.mortos.filter((m) => m !== null).length
    const canClose = mortosLeft === 0 && s.melds.some((m) => m.team !== team && m.cards.length >= BURACO_SIZE)
    const least = Math.min(...s.hands.filter((_, i) => teamOfSeat(i as Seat) !== team).map((h) => h.length))
    const closing = canClose ? (least <= 1 ? 0.55 : least === 2 ? 0.4 : least === 3 ? 0.28 : least <= 5 ? 0.15 : 0.06) : 0
    const stock = s.stock.length + mortosLeft * 11
    return Math.max(closing, stock <= 3 ? 1 : stock <= 7 ? 0.5 : stock <= 11 ? 0.25 : stock <= 15 ? 0.1 : 0)
  }

  interface Plan {
    readonly plays: Play[]
    /** The card to throw; null when the plan empties the hand. */
    readonly discard: number | null
    readonly value: number
    /** What the cards left in hand are worth (after the throw). */
    readonly hand: number
  }

  /** The best plan for this hand. `peek` weighs the hand before drawing: no card is thrown and it may not go out. */
  const planTurn = (s: HandState, seat: Seat, peek: boolean): Plan => {
    const team = teamOfSeat(seat)
    const hand = s.hands[seat]!
    const table = s.melds.filter((m) => m.team === team).map(toWork)
    const theirs = s.melds.filter((m) => m.team !== team).map(toWork)
    const hadBuraco = table.some((m) => m.cards.length >= BURACO_SIZE)
    const mortosLeft = s.mortos.filter((m) => m !== null).length
    const next = ((seat + 1) % 4) as Seat
    const partner = ((seat + 2) % 4) as Seat
    const prev = ((seat + 3) % 4) as Seat
    const counts = s.hands.map((h) => h.length)
    const nextKnown = s.known?.[next] ?? []
    const prevKnown = s.known?.[prev] ?? []

    // What nobody has shown me: not my hand, the table, the pile, or cards seen taken from the pile.
    const seen = new Uint8Array(104)
    for (const id of hand) seen[id] = 1
    for (const m of s.melds) for (const id of m.cards) seen[id] = 1
    for (const id of s.discard) seen[id] = 1
    for (const ids of s.known ?? []) for (const id of ids) seen[id] = 1
    const unseen = new Uint8Array(52)
    let unseenTotal = 0
    for (let id = 0; id < 104; id++) {
      if (seen[id]) continue
      unseen[id % 52]!++
      unseenTotal++
    }

    // How likely the hand ends before this player's next turn: the other team closing, or the stock running out.
    const risk = endRisk(s, team)

    /** What a card in hand is worth kept there. */
    const keepValue = (id: number, rest: readonly number[]): number => {
      const p = points(id)
      if (isTwo(id)) return (w.wild + p * w.keep) * (1 - risk) - p * w.stuck * risk
      let same = 0
      let near = 0
      let gap = 0
      for (const o of rest) {
        if (o === id) continue
        const l = linked(id, o)
        if (l === 3) same++
        else if (l === 1 && typeOf(o) !== typeOf(id)) near++
        else if (l === 2) gap++
      }
      let link = Math.max(same >= 2 ? 13 : same === 1 ? 8 : 0, near >= 2 ? 14 : near === 1 ? 9 : gap > 0 ? 4 : 0)
      if (same > 0 && near + gap > 0) link += 3
      if (link === 0 && table.some((m) => fitsNatural(m, id))) link = 12
      return (link * w.link + p * w.keep) * (1 - risk) - p * w.stuck * risk
    }

    const handValue = (cards: readonly number[]): number => cards.reduce((n, id) => n + keepValue(id, cards), 0)

    /** What a thrown card is worth to the next player. */
    const dangerMemo = new Map<number, number>()
    const danger = (id: number): number => {
      const memo = dangerMemo.get(id)
      if (memo !== undefined) return memo
      let cost = 0
      if (isTwo(id)) {
        cost = w.wildDanger
        if (theirs.some((m) => !m.wild && m.cards.length === BURACO_SIZE - 1)) cost += w.dirty
      } else {
        for (const m of theirs) {
          if (!fitsNatural(m, id)) continue
          const size = m.cards.length + 1
          const dirty = m.dirtyLocked || m.wild
          const gain = meldValue(m.kind, size, dirty) - meldValue(m.kind, size - 1, dirty)
          cost = Math.max(cost, w.feed + points(id) + Math.max(0, gain))
        }
        cost += Math.min(2, nextKnown.filter((o) => linked(id, o) !== 0).length) * w.known
        cost += Math.min(2, prevKnown.filter((o) => linked(id, o) !== 0).length) * w.known * 0.3
      }
      dangerMemo.set(id, cost)
      return cost
    }

    /** The chance the next card drawn lets these cards all go down (on the fly). */
    const outs = (works: readonly Work[], kept: readonly number[]): number => {
      if (kept.length > 4 || unseenTotal === 0) return 0
      let n = 0
      for (let t = 0; t < 52; t++) {
        if (unseen[t] === 0) continue
        const id = seen[t] ? t + 52 : t
        const useful = isTwo(id) || kept.some((o) => linked(id, o) !== 0) || works.some((m) => fitsNatural(m, id))
        if (!useful) continue
        const cards = [...kept, id]
        if (ALL_IN.some((o) => layDown(works, cards, o).rest.length === 0)) n += unseen[t]!
      }
      return n / unseenTotal
    }

    /** What closing the hand now is worth: the bonus and the cards the others are caught with. */
    const closing = (): number => 100 + (counts[next]! + counts[prev]! - counts[partner]!) * UNSEEN_POINTS

    // Going out (the morto, or closing): worth more the fewer cards stand in the way. The cards
    // that could not go down even with every 2 put to work are the ones to shed.
    const goal = mortosLeft > 0 ? w.morto : closing()
    let stranded: number[] | null = null
    if (goal > 0) {
      for (const o of ALL_IN) {
        const all = layDown(table, hand, o)
        if (!all.works.some((m) => m.cards.length >= BURACO_SIZE)) continue
        if (!stranded || all.rest.length < stranded.length) stranded = all.rest
      }
    }
    const race = (works: readonly Work[], kept: readonly number[], left: number): number => {
      if (!stranded) return 0
      if (left > 0 || kept.length > 4) return goal * NEXT_TURN * Math.pow(w.race, left)
      // Few cards and none in the way: count the cards that take it out, over the next two turns.
      const once = outs(works, kept)
      return goal * Math.max(NEXT_TURN * w.race, 1 - (1 - once) * (1 - once))
    }

    // The first buraco opens the way to the morto: the longest combination counts extra until then.
    const towardsFirst = (works: readonly Work[]): number =>
      FIRST_STEPS[
        Math.min(
          BURACO_SIZE,
          works.reduce((n, m) => Math.max(n, m.cards.length), 0),
        )
      ]!
    const startFirst = towardsFirst(table)

    // An unknown card from the stock: an average card, and it may go straight onto the table.
    let stockCard = 0
    if (peek) {
      let fit = 0
      for (let t = 0; t < 52; t++) {
        if (unseen[t] === 0 || t % 13 === WILD_RANK - 1) continue
        if (table.some((m) => fitsNatural(m, seen[t] ? t + 52 : t))) fit += unseen[t]!
      }
      const fits = unseenTotal > 0 ? fit / unseenTotal : 0
      stockCard = (w.stock + fits * w.stockFit + UNSEEN_POINTS * w.keep) * (1 - risk) - UNSEEN_POINTS * w.stuck * risk
    }

    let best: Plan | null = null
    const tried = new Set<string>()
    for (const o of OPTIONS) {
      const { works, rest } = layDown(table, hand, o)
      const buraco = works.some((m) => m.cards.length >= BURACO_SIZE)
      // A play leaves two cards or more, or none (and none only with a buraco on the table).
      if (rest.length === 0 && (peek || !buraco) && !takeBack(works, rest)) continue
      if (!peek) {
        if (rest.length === 1 && !takeBack(works, rest)) continue
        if (rest.length === 1) continue
      }
      const changed = works.filter((m) => m.added.length > 0)
      const key = changed.map((m) => `${m.id}:${m.added.join(',')}`).join('|')
      if (tried.has(key)) continue
      tried.add(key)

      let value = 0
      for (const m of changed) {
        value += workValue(m) - m.was
        for (const id of m.added) value += points(id)
      }
      if (!hadBuraco) value += w.first * (towardsFirst(works) - startFirst)
      const plays: Play[] = changed.map((m) => ({ meld: m.id ?? 'new', cards: m.added }))

      if (rest.length === 0) {
        value += goal
        if (!best || value > best.value) best = { plays, discard: null, value, hand: 0 }
        continue
      }
      const keeps = rest.map((id) => keepValue(id, rest))
      for (const k of keeps) value += k
      const inTheWay = stranded ? rest.filter((id) => stranded!.includes(id)).length : 0

      if (peek) {
        // The card drawn is thrown again, or it takes the place of the card that is least use.
        const cheapest = rest.reduce((n, id, i) => Math.min(n, keeps[i]! + danger(id)), Infinity)
        value += stockCard - Math.min(stockCard + STOCK_DANGER, cheapest)
        value += race(works, rest, Math.max(0, inTheWay - 1))
        if (!best || value > best.value) best = { plays, discard: null, value, hand: handValue(rest) }
        continue
      }
      // The card to throw: the one that costs least to lose and gives the next player least.
      const free = rest.filter((id) => !blockedThrow(s, id))
      const allowed = free.length > 0 ? free : rest
      const ranked = allowed
        .map((id) => {
          const left = stranded?.includes(id) ? inTheWay - 1 : inTheWay + (isTwo(id) ? 1 : 0)
          return { id, left, cost: keeps[rest.indexOf(id)]! + danger(id) - (stranded ? goal * NEXT_TURN * Math.pow(w.race, left) : 0) }
        })
        .sort((a, b) => a.cost - b.cost || a.id - b.id)
      for (const c of ranked.slice(0, stranded && inTheWay <= 1 ? 3 : 1)) {
        const kept = rest.filter((id) => id !== c.id)
        const total = value - keeps[rest.indexOf(c.id)]! - danger(c.id) + race(works, kept, c.left)
        if (!best || total > best.value) best = { plays, discard: c.id, value: total, hand: handValue(kept) }
      }
    }
    if (best) return best
    // Nothing fits the rules above (it cannot happen with two cards or more): throw anything allowed.
    const free = hand.filter((id) => !blockedThrow(s, id))
    return { plays: [], discard: (free.length > 0 ? free : hand)[0] ?? null, value: 0, hand: 0 }
  }

  /** Whether to take the discard pile rather than draw from the stock. */
  const wantsPile = (s: HandState, seat: Seat): boolean => {
    if (s.discard.length === 0 || !legal(s, seat, { type: 'take' })) return false
    const taken = applyMove(s, seat, { type: 'take' })
    const withPile = planTurn(taken, seat, false)
    const mortosLeft = s.mortos.filter((m) => m !== null).length
    if (s.stock.length === 0 && mortosLeft === 0) {
      // Drawing would end the hand: play on only if the pile puts cards on the table.
      return withPile.plays.length > 0 && withPile.value > 0
    }
    const without = planTurn(s, seat, true)
    // One card that does nothing for the hand may still be worth taking, to keep the next player
    // from picking up two. Not for the player holding the fewest cards, though: if all four did it
    // every turn, nobody would draw and the hand would go round in circles for ever.
    if (s.discard.length === 1 && withPile.plays.length === 0 && withPile.hand <= without.hand) {
      const mine = s.hands[seat]!.length
      if (s.hands.every((h) => h.length >= mine)) return false
    }
    // The pile left behind goes to the next player.
    return withPile.value > without.value - w.gift * giftValue(s, seat)
  }

  /** What the pile is worth to the next player if it is left where it is. */
  const giftValue = (s: HandState, seat: Seat): number => {
    const team = teamOfSeat(seat)
    const theirs = s.melds.filter((m) => m.team !== team).map(toWork)
    const nextKnown = s.known?.[(seat + 1) % 4] ?? []
    // Cards are no gift to a team about to be caught with them, or to a player about to go out.
    const risk = endRisk(s, team === 'A' ? 'B' : 'A')
    const nextCards = s.hands[(seat + 1) % 4]!.length
    const wanted = theirs.some((m) => m.cards.length >= BURACO_SIZE) ? Math.min(1, nextCards / 6) : 1
    let value = 0
    for (const id of s.discard) {
      const p = points(id)
      let worth = 3 + p * w.keep + (nextKnown.some((o) => linked(id, o) !== 0) ? w.known * 0.5 : 0)
      if (isTwo(id)) worth = w.wildDanger
      else if (theirs.some((m) => fitsNatural(m, id))) worth = w.feed + p
      value += worth * wanted * (1 - risk) - p * w.stuck * risk
    }
    return value
  }

  return (s, seat) => {
    if (s.phase === 'draw') return wantsPile(s, seat) ? { type: 'take' } : { type: 'draw' }
    const plan = planTurn(s, seat, false)
    if (plan.plays.length > 0) {
      const move: Move = { type: 'play', plays: plan.plays }
      if (legal(s, seat, move)) return move
    }
    const hand = s.hands[seat]!
    const card = plan.plays.length === 0 && plan.discard !== null ? plan.discard : planDiscardOnly(s, seat)
    if (legal(s, seat, { type: 'discard', card })) return { type: 'discard', card }
    return { type: 'discard', card: hand.find((id) => legal(s, seat, { type: 'discard', card: id })) ?? hand[0]! }
  }

  /** The throw when no play is made (a planned play the engine refused; it should not happen). */
  function planDiscardOnly(s: HandState, seat: Seat): number {
    const hand = s.hands[seat]!
    const free = hand.filter((id) => !blockedThrow(s, id))
    const allowed = free.length > 0 ? free : hand
    return [...allowed].sort((a, b) => Number(isTwo(a)) - Number(isTwo(b)) || points(b) - points(a) || a - b)[0]!
  }
}

/** A computer player with its own weights: for simulations that tune them. */
export const createBot = (weights: Partial<BotWeights> = {}): ((s: HandState, seat: Seat) => Move) =>
  createBotImpl({ ...BOT_WEIGHTS, ...weights })

/** The computer's next move for the seat on turn. */
export const botMove: (s: HandState, seat: Seat) => Move = createBot()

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
