import { memo, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { StyleSheet, View } from 'react-native'
import Animated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withTiming } from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'
import { CardBack, PlayingCard } from './PlayingCard'

/** One card on its way across the table: where from, where to (centres, in window points), and how. */
export interface FlightSpec {
  readonly card: number | null
  readonly flip: boolean
  readonly from: { readonly x: number; readonly y: number; readonly scale: number }
  readonly to: { readonly x: number; readonly y: number; readonly scale: number }
  readonly delay: number
  readonly duration: number
}

export interface FlightLayerHandle {
  /** Sends these cards flying; flights from moves before the previous one are dropped. */
  readonly launch: (specs: readonly FlightSpec[]) => void
  /** This layer's place in the window (flights are given in window points). */
  readonly measure: (cb: (x: number, y: number) => void) => void
}

type Flying = FlightSpec & { readonly key: number; readonly batch: number }

/** Never more than this many cards in the air (rapid moves drop the oldest). */
const MAX_FLYING = 24

/**
 * The cards in the air, drawn over the table. Each flight runs on the UI thread from start to end
 * and takes itself away when it lands; nothing else on the table re-renders while cards fly, and
 * the layer never takes a touch.
 */
export function FlightLayer({ ref, w, h }: { ref: Ref<FlightLayerHandle>; w: number; h: number }) {
  const [flying, setFlying] = useState<readonly Flying[]>([])
  const view = useRef<{ measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => void } | null>(null)
  const next = useRef({ key: 0, batch: 0 })
  useImperativeHandle(
    ref,
    () => ({
      launch: (specs) => {
        if (specs.length === 0) return
        const batch = ++next.current.batch
        const added = specs.map((s) => ({ ...s, key: ++next.current.key, batch }))
        // Later moves finish earlier ones: only the move just before this one may still be landing.
        setFlying((now) => [...now.filter((f) => f.batch >= batch - 1), ...added].slice(-MAX_FLYING))
      },
      measure: (cb) => {
        if (view.current) view.current.measureInWindow((x, y) => cb(x, y))
        else cb(0, 0)
      },
    }),
    [],
  )
  const [landed] = useState(() => (key: number) => setFlying((now) => now.filter((f) => f.key !== key)))
  return (
    <View
      ref={(v) => {
        view.current = v
      }}
      collapsable={false}
      style={styles.layer}
      testID="flights">
      {flying.map((f) => (
        <FlyingCard key={f.key} flight={f} w={w} h={h} onLanded={landed} />
      ))}
    </View>
  )
}

const FlyingCard = memo(function FlyingCard({
  flight,
  w,
  h,
  onLanded,
}: {
  flight: Flying
  w: number
  h: number
  onLanded: (key: number) => void
}) {
  const { from, to, key, delay, duration, flip } = flight
  const p = useSharedValue(0)
  useEffect(() => {
    p.set(
      withDelay(
        delay,
        withTiming(1, { duration, easing: Easing.out(Easing.cubic) }, () => {
          scheduleOnRN(onLanded, key)
        }),
      ),
    )
  }, [p, delay, duration, key, onLanded])
  // A slight lift in the middle of the way and a tilt that straightens out, like a dealt card.
  const lift = Math.min(18, Math.hypot(to.x - from.x, to.y - from.y) * 0.08)
  const tilt = ((key * 37) % 17) - 8
  const moving = useAnimatedStyle(() => {
    const t = p.get()
    // Turning face up: the card closes edge-on, then opens showing its face.
    const turn = flip ? Math.abs(Math.cos(Math.min(1, t / 0.7) * Math.PI)) : 1
    return {
      opacity: t > 0 ? 1 : 0,
      transform: [
        { translateX: from.x + (to.x - from.x) * t - w / 2 },
        { translateY: from.y + (to.y - from.y) * t - h / 2 - lift * Math.sin(Math.PI * t) },
        { scale: from.scale + (to.scale - from.scale) * t },
        { rotate: `${tilt * (1 - t)}deg` },
        { scaleX: Math.max(0.02, turn) },
      ],
    }
  })
  const face = useAnimatedStyle(() => ({ opacity: !flip || p.get() >= 0.35 ? 1 : 0 }))
  const dims = { w, h }
  return (
    <Animated.View style={[styles.card, moving]}>
      {flight.card === null || flip ? <CardBack w={w} h={h} /> : null}
      {flight.card !== null ? (
        <Animated.View style={[flip ? styles.over : null, face]}>
          <PlayingCard id={flight.card} dims={dims} />
        </Animated.View>
      ) : null}
    </Animated.View>
  )
})

const styles = StyleSheet.create({
  // Left to right whatever the language: flights are placed in window points. Clipped, so a card
  // landing at the screen's edge never makes the page longer.
  layer: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, direction: 'ltr', pointerEvents: 'none', overflow: 'hidden' },
  card: { position: 'absolute', left: 0, top: 0 },
  over: { position: 'absolute', left: 0, top: 0 },
})
