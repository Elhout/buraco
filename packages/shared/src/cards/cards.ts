/**
 * Cards for Buraco (Professional): two French decks without jokers, 104 cards. A card is a number
 * 0..103: deck = id / 52, suit = (id % 52) / 13, rank = id % 13 + 1 (1 = ace, 11–13 = J Q K).
 * The 2 is the only wild card.
 */
export type Suit = 'S' | 'H' | 'D' | 'C'
export const SUITS: readonly Suit[] = ['S', 'H', 'D', 'C']
export const DECK_SIZE = 104
export const HAND_SIZE = 11
export const WILD_RANK = 2

export interface Card {
  readonly id: number
  readonly suit: Suit
  /** 1 = ace … 13 = king. */
  readonly rank: number
}

export const cardOf = (id: number): Card => {
  if (!Number.isInteger(id) || id < 0 || id >= DECK_SIZE) throw new RangeError(`not a card: ${id}`)
  const r = id % 52
  return { id, suit: SUITS[Math.floor(r / 13)]!, rank: (r % 13) + 1 }
}

/** The id of a card in the first deck (the second deck's copy is id + 52). Handy in tests. */
export const cardId = (rank: number, suit: Suit, deck: 0 | 1 = 0): number => deck * 52 + SUITS.indexOf(suit) * 13 + (rank - 1)

/** Points a card is worth: A 15; 2 and 8–K 10; 3–7 5. */
export const cardPoints = (rank: number): number => (rank === 1 ? 15 : rank >= 3 && rank <= 7 ? 5 : 10)

export const isTwo = (id: number): boolean => cardOf(id).rank === WILD_RANK

export const fullDeck = (): number[] => Array.from({ length: DECK_SIZE }, (_, i) => i)

/** A seeded random source in [0, 1) (mulberry32): the server seeds it from crypto, tests from a constant. */
export const seededRandom = (seed: number): (() => number) => {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Fisher–Yates on a copy. */
export const shuffle = <T>(items: readonly T[], random: () => number): T[] => {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[out[i], out[j]] = [out[j]!, out[i]!]
  }
  return out
}
