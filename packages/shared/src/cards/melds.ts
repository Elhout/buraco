import { type Suit, WILD_RANK, cardOf } from './cards'

/**
 * Which combinations are legal (Buraco Professional):
 * - a run: 3+ cards of one suit in order; the ace is low (A 2 3) or high (Q K A), never both
 *   ends of a wrap (K A 2); two aces may close both ends (A … K A).
 * - a set: 3+ cards of the same rank, any suits.
 * - at most one wild 2 per combination. A 2 of the run's suit in its own place (A 2 3) is natural.
 * - a set made only of 2s is natural (a "buraco of 2s" wins the game).
 * When a combination can be read more than one way, the cleanest reading wins (no wild if possible).
 */
export type MeldKind = 'run' | 'set'

export interface MeldShape {
  readonly kind: MeldKind
  /** Runs: the suit. */
  readonly suit?: Suit
  /** Sets: the rank. */
  readonly rank?: number
  /** The card id playing as a wild 2, or null when the combination is natural (clean). */
  readonly wild: number | null
  /** Runs: lowest and highest position covered, 1..14 (14 = high ace). */
  readonly low?: number
  readonly high?: number
}

export const MIN_MELD = 3
export const BURACO_SIZE = 7

function analyzeSet(ids: readonly number[]): MeldShape | null {
  const cards = ids.map(cardOf)
  if (cards.every((c) => c.rank === WILD_RANK)) return { kind: 'set', rank: WILD_RANK, wild: null }
  const twos = cards.filter((c) => c.rank === WILD_RANK)
  const naturals = cards.filter((c) => c.rank !== WILD_RANK)
  if (twos.length > 1) return null
  const rank = naturals[0]!.rank
  if (naturals.some((c) => c.rank !== rank)) return null
  return { kind: 'set', rank, wild: twos[0]?.id ?? null }
}

/** Positions of natural cards (ace low or high), consecutive with at most one gap for the wild. */
function fitRun(naturalRanks: readonly number[], hasWild: boolean): { low: number; high: number } | null {
  const aces = naturalRanks.filter((r) => r === 1).length
  const others = naturalRanks.filter((r) => r !== 1)
  if (aces > 2) return null
  const options: number[][] = aces === 0 ? [[]] : aces === 1 ? [[1], [14]] : [[1, 14]]
  for (const acePositions of options) {
    const positions = [...others, ...acePositions].sort((a, b) => a - b)
    if (new Set(positions).size !== positions.length) continue
    const low = positions[0]!
    const high = positions[positions.length - 1]!
    const gaps = high - low + 1 - positions.length
    if (!hasWild) {
      if (gaps === 0) return { low, high }
      continue
    }
    if (gaps === 1) return { low, high }
    if (gaps === 0) {
      if (high < 14) return { low, high: high + 1 }
      if (low > 1) return { low: low - 1, high }
    }
  }
  return null
}

function analyzeRun(ids: readonly number[]): MeldShape | null {
  const cards = ids.map(cardOf)
  const twos = cards.filter((c) => c.rank === WILD_RANK)
  const others = cards.filter((c) => c.rank !== WILD_RANK)
  if (others.length === 0 || twos.length > 2) return null
  const suit = others[0]!.suit
  if (others.some((c) => c.suit !== suit)) return null
  // Which 2 (if any) plays wild: try the natural readings first.
  const readings: { natural: typeof twos; wild: (typeof twos)[number] | null }[] = []
  if (twos.length === 0) readings.push({ natural: [], wild: null })
  if (twos.length === 1) {
    if (twos[0]!.suit === suit) readings.push({ natural: twos, wild: null })
    readings.push({ natural: [], wild: twos[0]! })
  }
  if (twos.length === 2) {
    for (const [i, j] of [
      [0, 1],
      [1, 0],
    ] as const) {
      if (twos[i]!.suit === suit) readings.push({ natural: [twos[i]!], wild: twos[j]! })
    }
  }
  for (const r of readings) {
    const fit = fitRun(
      [...others, ...r.natural].map((c) => c.rank),
      r.wild !== null,
    )
    if (fit) return { kind: 'run', suit, wild: r.wild?.id ?? null, ...fit }
  }
  return null
}

/** The legal reading of these cards as a combination, or null. `kind` keeps an existing combination's kind. */
export function analyzeMeld(ids: readonly number[], kind?: MeldKind): MeldShape | null {
  if (ids.length < MIN_MELD || new Set(ids).size !== ids.length) return null
  if (kind === 'set') return analyzeSet(ids)
  if (kind === 'run') return analyzeRun(ids)
  return analyzeRun(ids) ?? analyzeSet(ids)
}
