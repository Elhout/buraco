import { cardOf, cardPoints } from './cards'
import { type CardTeam, type HandState, isBuraco, isClean, teamOfSeat } from './engine'

/** Scoring a hand: docs/SPEC.md, "Cards tab", Scoring a hand. */
export const CLEAN_BURACO_BONUS = 200
export const DIRTY_BURACO_BONUS = 100
export const CLOSING_BONUS = 100
export const NO_MORTO_PENALTY = 100
/** A team that ends a hand without a single buraco (clean or dirty) scores exactly this for the hand. */
export const NO_BURACO_SCORE = -200

export interface TeamHandScore {
  /** Points of every card in the team's combinations. */
  readonly melded: number
  readonly buracoBonus: number
  readonly closing: number
  /** −100 when the team never took a morto, else 0. */
  readonly noMorto: number
  /** Minus the points of cards left in the team's hands. */
  readonly inHand: number
  /**
   * True when the team made no buraco this hand: its hand is then worth NO_BURACO_SCORE, whatever
   * its cards (the other lines are shown for reference only).
   */
  readonly noBuraco: boolean
  readonly total: number
}

const points = (ids: readonly number[]): number => ids.reduce((sum, id) => sum + cardPoints(cardOf(id).rank), 0)

export function scoreHand(s: HandState): Readonly<Record<CardTeam, TeamHandScore>> {
  const score = (team: CardTeam): TeamHandScore => {
    const melds = s.melds.filter((m) => m.team === team)
    const melded = points(melds.flatMap((m) => m.cards))
    const buracoBonus = melds.filter(isBuraco).reduce((sum, m) => sum + (isClean(m) ? CLEAN_BURACO_BONUS : DIRTY_BURACO_BONUS), 0)
    const closing = s.end?.reason === 'closed' && s.end.team === team ? CLOSING_BONUS : 0
    const noMorto = s.mortoTaken[team] ? 0 : -NO_MORTO_PENALTY
    const inHand = 0 - points(s.hands.flatMap((h, seat) => (teamOfSeat(seat as 0 | 1 | 2 | 3) === team ? h : [])))
    const noBuraco = !melds.some(isBuraco)
    const total = noBuraco ? NO_BURACO_SCORE : melded + buracoBonus + closing + noMorto + inHand
    return { melded, buracoBonus, closing, noMorto, inHand, noBuraco, total }
  }
  return { A: score('A'), B: score('B') }
}

/**
 * The 75 points rule: a team that starts a hand with 1,000+ points must score at least `required`
 * (75 to begin with) in it. Missing costs 20 and raises the next minimum by 20; meeting it resets
 * the minimum to 75.
 */
export const MINIMUM_RULE_FROM = 1000
export const MINIMUM_START = 75
export const MINIMUM_STEP = 20
export const MINIMUM_PENALTY = 20

export interface MinimumRuleResult {
  /** The hand score to record (after any penalty). */
  readonly score: number
  readonly missed: boolean
  /** The minimum for the team's next hand. */
  readonly nextRequired: number
}

export function applyMinimumRule(totalBefore: number, handScore: number, required: number = MINIMUM_START): MinimumRuleResult {
  if (totalBefore < MINIMUM_RULE_FROM) return { score: handScore, missed: false, nextRequired: MINIMUM_START }
  if (handScore >= required) return { score: handScore, missed: false, nextRequired: MINIMUM_START }
  return { score: handScore - MINIMUM_PENALTY, missed: true, nextRequired: required + MINIMUM_STEP }
}
