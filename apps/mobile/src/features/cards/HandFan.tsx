import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { type LayoutChangeEvent, StyleSheet, View } from 'react-native'
import { GestureDetector, useCompetingGestures, usePanGesture, useTapGesture } from 'react-native-gesture-handler'
import Animated, { FadeIn, LinearTransition, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'
import { SUIT_SYMBOL, fanLayout, rankLabel } from './model'
import { CARD_SIZE, PlayingCard } from './PlayingCard'
import { cards as engine } from '@buraco/shared'
import type { ZoneView } from './TableMelds'

const { w: CARD_W, h: CARD_H } = CARD_SIZE.hand
const DOUBLE_TAP_MS = 350
/** Fan geometry, shared with the drop code that finds where a dragged card lands in your hand. */
export const HAND_ROW_H = CARD_H + 10
export const HAND_PAD_TOP = 14

export interface HandFanProps {
  readonly cards: readonly number[]
  readonly selected: readonly number[]
  /** Cards you just drew or took: marked so you can see what you got. */
  readonly fresh?: readonly number[]
  /** Cards still flying in: each shows in its place once it lands (card → wait in ms). */
  readonly arrive?: ReadonlyMap<number, number>
  readonly onTap: (id: number) => void
  readonly onDoubleTap: (id: number) => void
  /** A card was dragged and let go at a point on the screen. */
  readonly onDrop: (id: number, x: number, y: number) => void
  readonly onDragStart: () => void
  /** Registers the fan as a drop target (dragging within your hand rearranges it). */
  readonly fanRef?: (view: ZoneView | null) => void
  /** A straight row instead of a curved fan (the sideways table). */
  readonly flat?: boolean
}

/**
 * Your hand, fanned at the bottom of the table. Tap to select, double-tap to discard, drag onto
 * the table to play (the drop target decides: discard pile, a combination, your side).
 */
export function HandFan({
  cards,
  selected,
  fresh = [],
  arrive,
  onTap,
  onDoubleTap,
  onDrop,
  onDragStart,
  fanRef,
  flat = false,
}: HandFanProps) {
  const [width, setWidth] = useState(0)
  const lastTap = useRef<{ id: number; at: number } | null>(null)
  // The latest handlers, behind functions that never change, so a card only re-renders when it moves.
  const latest = useRef({ onTap, onDoubleTap, onDrop, onDragStart })
  useLayoutEffect(() => {
    latest.current = { onTap, onDoubleTap, onDrop, onDragStart }
  })
  const handlers = useMemo<CardHandlers>(
    () => ({
      tap: (id) => {
        const now = Date.now()
        if (lastTap.current?.id === id && now - lastTap.current.at < DOUBLE_TAP_MS) {
          lastTap.current = null
          latest.current.onDoubleTap(id)
        } else {
          lastTap.current = { id, at: now }
          latest.current.onTap(id)
        }
      },
      drop: (id, x, y) => latest.current.onDrop(id, x, y),
      dragStart: () => latest.current.onDragStart(),
    }),
    [],
  )
  const { step, rows } = fanLayout(cards.length, Math.max(width, CARD_W), CARD_W)
  const rowHeight = HAND_ROW_H
  return (
    <View
      ref={(v) => fanRef?.(v)}
      collapsable={false}
      style={[styles.fan, { height: rows.length * rowHeight + HAND_PAD_TOP }]}
      onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}>
      {width > 0
        ? rows.map((row, r) =>
            row.map((index, i) => {
              const id = cards[index]!
              const n = row.length
              const spread = flat ? 0 : Math.min(2.4, 26 / Math.max(n, 1))
              const offset = i - (n - 1) / 2
              const left = (width - (CARD_W + step * (n - 1))) / 2 + i * step
              return (
                <HandCard
                  key={id}
                  id={id}
                  left={left}
                  top={HAND_PAD_TOP + r * rowHeight + (flat ? 0 : Math.abs(offset) * Math.abs(offset) * 0.35)}
                  rotate={offset * spread}
                  selected={selected.includes(id)}
                  fresh={fresh.includes(id)}
                  enterDelay={arrive?.get(id) ?? 0}
                  handlers={handlers}
                />
              )
            }),
          )
        : null}
    </View>
  )
}

interface CardHandlers {
  readonly tap: (id: number) => void
  readonly drop: (id: number, x: number, y: number) => void
  readonly dragStart: () => void
}

/**
 * One card of the hand. The drag runs on the UI thread (the card follows the finger even while the
 * app is busy); only the drop is handed to JavaScript. Moving between slots (sorting, drawing,
 * playing) slides instead of jumping.
 */
const HandCard = memo(function HandCard({
  id,
  left,
  top,
  rotate,
  selected,
  fresh,
  enterDelay,
  handlers,
}: {
  id: number
  left: number
  top: number
  rotate: number
  selected: boolean
  fresh: boolean
  enterDelay: number
  handlers: CardHandlers
}) {
  const x = useSharedValue(0)
  const y = useSharedValue(0)
  const lift = useSharedValue(0)
  const { tap, drop, dragStart } = handlers
  const pan = usePanGesture({
    minDistance: 8,
    onActivate: () => {
      'worklet'
      lift.value = withTiming(1, { duration: 90 })
      scheduleOnRN(dragStart)
    },
    onUpdate: (e) => {
      'worklet'
      x.value = e.translationX
      y.value = e.translationY
    },
    onDeactivate: (e) => {
      'worklet'
      lift.value = withTiming(0, { duration: 140 })
      x.value = withTiming(0, { duration: 160 })
      y.value = withTiming(0, { duration: 160 })
      if (!e.canceled) scheduleOnRN(drop, id, e.absoluteX, e.absoluteY)
    },
  })
  const tapGesture = useTapGesture({ runOnJS: true, maxDuration: 400, onActivate: () => tap(id) })
  const gesture = useCompetingGestures(pan, tapGesture)
  const moving = useAnimatedStyle(() => ({
    zIndex: lift.value > 0 ? 100 : 0,
    transform: [
      { translateX: x.value },
      { translateY: y.value },
      { rotate: `${rotate * (1 - lift.value)}deg` },
      { scale: 1 + 0.08 * lift.value },
    ],
  }))
  const c = engine.cardOf(id)
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View
        layout={SLIDE}
        entering={FadeIn.duration(160).delay(enterDelay)}
        accessibilityRole="button"
        accessibilityLabel={`${rankLabel(c.rank)}${SUIT_SYMBOL[c.suit]}`}
        accessibilityState={{ selected }}
        testID={`card-${id}`}
        style={[styles.slot, { left, top: top - (selected ? 22 : 0) }, moving]}>
        <PlayingCard id={id} selected={selected} />
        {fresh ? <View style={styles.freshDot} /> : null}
      </Animated.View>
    </GestureDetector>
  )
})

const SLIDE = LinearTransition.duration(180)

const styles = StyleSheet.create({
  // Always laid out left to right, like cards held in a hand; the drop maths assumes it too.
  fan: { width: '100%', direction: 'ltr' },
  slot: { position: 'absolute' },
  // A card you just drew or took: one small dot above it (it also waits at the end of your hand).
  freshDot: {
    position: 'absolute',
    top: -6,
    alignSelf: 'center',
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#4FD18B',
    borderWidth: 2,
    borderColor: '#123A29',
  },
})
