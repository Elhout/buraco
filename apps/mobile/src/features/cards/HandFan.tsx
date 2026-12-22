import { useRef, useState } from 'react'
import { type LayoutChangeEvent, StyleSheet, View } from 'react-native'
import { GestureDetector, useCompetingGestures, usePanGesture, useTapGesture } from 'react-native-gesture-handler'
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'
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
  readonly onTap: (id: number) => void
  readonly onDoubleTap: (id: number) => void
  /** A card was dragged and let go at a point on the screen. */
  readonly onDrop: (id: number, x: number, y: number) => void
  readonly onDragStart: () => void
  /** Registers the fan as a drop target (dragging within your hand rearranges it). */
  readonly fanRef?: (view: ZoneView | null) => void
}

/**
 * Your hand, fanned at the bottom of the table. Tap to select, double-tap to discard, drag onto
 * the table to play (the drop target decides: discard pile, a combination, your side).
 */
export function HandFan({ cards, selected, fresh = [], onTap, onDoubleTap, onDrop, onDragStart, fanRef }: HandFanProps) {
  const [width, setWidth] = useState(0)
  const lastTap = useRef<{ id: number; at: number } | null>(null)
  const { step, rows } = fanLayout(cards.length, Math.max(width, CARD_W), CARD_W)
  const tap = (id: number): void => {
    const now = Date.now()
    if (lastTap.current?.id === id && now - lastTap.current.at < DOUBLE_TAP_MS) {
      lastTap.current = null
      onDoubleTap(id)
    } else {
      lastTap.current = { id, at: now }
      onTap(id)
    }
  }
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
              const spread = Math.min(2.4, 26 / Math.max(n, 1))
              const offset = i - (n - 1) / 2
              const left = (width - (CARD_W + step * (n - 1))) / 2 + i * step
              return (
                <HandCard
                  key={id}
                  id={id}
                  left={left}
                  top={HAND_PAD_TOP + r * rowHeight + Math.abs(offset) * Math.abs(offset) * 0.35}
                  rotate={offset * spread}
                  selected={selected.includes(id)}
                  fresh={fresh.includes(id)}
                  onTap={tap}
                  onDrop={onDrop}
                  onDragStart={onDragStart}
                />
              )
            }),
          )
        : null}
    </View>
  )
}

function HandCard({
  id,
  left,
  top,
  rotate,
  selected,
  fresh,
  onTap,
  onDrop,
  onDragStart,
}: {
  id: number
  left: number
  top: number
  rotate: number
  selected: boolean
  fresh: boolean
  onTap: (id: number) => void
  onDrop: (id: number, x: number, y: number) => void
  onDragStart: () => void
}) {
  const x = useSharedValue(0)
  const y = useSharedValue(0)
  const [dragging, setDragging] = useState(false)
  const pan = usePanGesture({
    runOnJS: true,
    minDistance: 8,
    onActivate: () => {
      setDragging(true)
      onDragStart()
    },
    onUpdate: (e) => {
      x.value = e.translationX
      y.value = e.translationY
    },
    onDeactivate: (e) => {
      setDragging(false)
      x.value = withTiming(0, { duration: 160 })
      y.value = withTiming(0, { duration: 160 })
      if (!e.canceled) onDrop(id, e.absoluteX, e.absoluteY)
    },
  })
  const tap = useTapGesture({ runOnJS: true, maxDuration: 400, onActivate: () => onTap(id) })
  const gesture = useCompetingGestures(pan, tap)
  const lifted = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }] }))
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View
        accessibilityRole="button"
        accessibilityLabel={`${rankLabel(engine.cardOf(id).rank)}${SUIT_SYMBOL[engine.cardOf(id).suit]}`}
        accessibilityState={{ selected }}
        style={[
          styles.slot,
          {
            left,
            top: top - (selected ? 14 : fresh ? 10 : 0),
            zIndex: dragging ? 100 : undefined,
            transform: [{ rotate: `${dragging ? 0 : rotate}deg` }],
          },
          lifted,
        ]}>
        <PlayingCard id={id} selected={selected} />
        {fresh && !selected ? (
          <View style={styles.fresh}>
            <View style={styles.freshDot} />
          </View>
        ) : null}
      </Animated.View>
    </GestureDetector>
  )
}

const styles = StyleSheet.create({
  fan: { width: '100%' },
  slot: { position: 'absolute' },
  // A just-drawn card: a bright frame and a dot, so you can see which card you got.
  fresh: {
    position: 'absolute',
    top: -3,
    bottom: -3,
    start: -3,
    end: -3,
    borderRadius: 7,
    borderWidth: 3,
    borderColor: '#4FD18B',
    alignItems: 'center',
    pointerEvents: 'none',
  },
  freshDot: {
    position: 'absolute',
    top: -9,
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#4FD18B',
    borderWidth: 2,
    borderColor: '#123A29',
  },
})
