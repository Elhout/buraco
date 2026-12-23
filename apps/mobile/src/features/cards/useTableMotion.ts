import { cards } from '@buraco/shared'
import { useEffect, useRef, useState } from 'react'
import { useReducedMotion } from 'react-native-reanimated'
import { type MotionPlan, type Seat, type TableMoment, NO_MOTION, momentSettled, planMotion } from './motion'
import { playSound, preloadSounds } from './sounds'

/** Everything a move can change, as one short text (a table view is rebuilt on every render). */
const viewKey = (v: cards.TableView): string =>
  JSON.stringify([
    v.handNo,
    v.phase,
    v.turn,
    v.winner,
    v.lastMove,
    v.stockCount,
    v.discard.length,
    v.discard[v.discard.length - 1],
    v.melds.map((m) => m.cards.length),
    v.handCounts,
    v.mortos,
  ])

const handsKey = (hands: TableMoment['hands']): string =>
  ([0, 1, 2, 3] as const).map((s) => (hands[s] ? [...hands[s]].sort((a, b) => a - b).join('.') : '-')).join('|')

interface Tracked {
  readonly key: string
  readonly moment: TableMoment
  readonly staged: ReadonlySet<number>
  readonly plan: MotionPlan
  /** Goes up with every new plan, so the table launches each one once. */
  readonly seq: number
}

/**
 * Follows the table from one moment to the next and says what should move and sound
 * (`planMotion`). The plan is ready in the same render as the change, so cards that are still in
 * the air can wait before they show where they land. Plays the sounds itself; the screen launches
 * the flights (it knows where things are). With the system's "reduce motion" on, sounds only.
 */
export function useTableMotion({
  view,
  hands,
  staged,
  me,
  watching = false,
  animate = true,
}: {
  view: cards.TableView
  hands: TableMoment['hands']
  /** Your own cards already lying on the table as a plan. */
  staged?: ReadonlySet<number>
  me: Seat | null
  watching?: boolean
  /** False when this change is not a move (a replay stepping back or jumping). */
  animate?: boolean
}): { plan: MotionPlan; seq: number } {
  const still = useReducedMotion()
  const key = `${viewKey(view)}#${handsKey(hands)}`
  const [tracked, setTracked] = useState<Tracked>(() => {
    const moment = { view, hands }
    const plan = animate ? planMotion(null, moment, { me, watching }) : NO_MOTION
    return { key, moment, staged: new Set(staged), plan, seq: plan === NO_MOTION ? 0 : 1 }
  })
  let now = tracked
  if (tracked.key !== key) {
    // Online, the table and the hand arrive one after the other: wait until they agree.
    const settled = ([0, 1, 2, 3] as const).every((s) => !hands[s] || momentSettled(view, s, hands[s]))
    if (settled) {
      const moment = { view, hands }
      const plan = animate ? planMotion({ ...tracked.moment, staged: tracked.staged }, moment, { me, watching }) : NO_MOTION
      now = { key, moment, staged: new Set(staged), plan, seq: tracked.seq + (plan === NO_MOTION ? 0 : 1) }
      setTracked(now)
    }
  } else if (staged && [...staged].some((id) => !tracked.staged.has(id))) {
    // Remember what was planned on the table, so those cards do not fly again when they are played.
    now = { ...tracked, staged: new Set([...tracked.staged, ...staged]) }
    setTracked(now)
  }

  useEffect(() => preloadSounds(), [])
  const { plan, seq } = now
  // Sounds for a move play even when the next move follows at once (they are short); all that is
  // dropped is what is still waiting when the table closes, or a pile-up after a long pause.
  const waiting = useRef(new Set<ReturnType<typeof setTimeout>>())
  useEffect(() => {
    const timers = waiting.current
    return () => {
      for (const t of timers) clearTimeout(t)
      timers.clear()
    }
  }, [])
  useEffect(() => {
    for (const s of plan.sounds) {
      if (s.delay <= 0) playSound(s.name)
      else if (waiting.current.size < 8) {
        const timer = setTimeout(() => {
          waiting.current.delete(timer)
          playSound(s.name)
        }, s.delay)
        waiting.current.add(timer)
      }
    }
    // Once per plan: `seq` names it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seq])

  // Once everything has landed nothing waits any more (a card coming back to your hand shows at once).
  const landing = plan.arrive.size > 0 ? Math.max(...plan.arrive.values()) + 200 : 0
  useEffect(() => {
    if (landing === 0) return
    const timer = setTimeout(
      () => setTracked((t) => (t.seq === seq && t.plan.arrive.size > 0 ? { ...t, plan: { ...t.plan, arrive: NO_MOTION.arrive } } : t)),
      landing,
    )
    return () => clearTimeout(timer)
  }, [seq, landing])

  if (!still || plan === NO_MOTION) return { plan, seq }
  return { plan: { ...NO_MOTION, sounds: plan.sounds }, seq }
}
