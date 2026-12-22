import { cards } from '@buraco/shared'
import { memo } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import Svg, { Line, Rect } from 'react-native-svg'
import { font } from '@/theme/tokens'
import { SUIT_SYMBOL, rankLabel } from './model'

/**
 * A classic playing card: rank over a small suit in the top-left and bottom-right corners, the
 * traditional pip layout for A–10, and our own framed design for J, Q and K (no copied art). Faces always use Latin
 * ranks, like the A/B team labels. Sizes: hand (your cards), pile (discard), meld (on the table).
 */
export type CardSize = 'hand' | 'pile' | 'meld'

export const CARD_SIZE: Readonly<Record<CardSize, { w: number; h: number }>> = {
  hand: { w: 52, h: 74 },
  pile: { w: 46, h: 65 },
  meld: { w: 40, h: 56 },
}

const RED = '#C0262D'
const BLACK = '#17181A'
export const FELT = '#1D5C40'

interface PlayingCardProps {
  readonly id: number
  readonly size?: CardSize
  readonly selected?: boolean
  readonly onPress?: () => void
}

/** Pip centres for A–10 as fractions of the pip area (x across, y down): the traditional layout. */
const PIPS: Readonly<Record<number, readonly (readonly [number, number])[]>> = {
  1: [[0.5, 0.5]],
  2: [
    [0.5, 0],
    [0.5, 1],
  ],
  3: [
    [0.5, 0],
    [0.5, 0.5],
    [0.5, 1],
  ],
  4: [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ],
  5: [
    [0, 0],
    [1, 0],
    [0.5, 0.5],
    [0, 1],
    [1, 1],
  ],
  6: [
    [0, 0],
    [1, 0],
    [0, 0.5],
    [1, 0.5],
    [0, 1],
    [1, 1],
  ],
  7: [
    [0, 0],
    [1, 0],
    [0.5, 0.25],
    [0, 0.5],
    [1, 0.5],
    [0, 1],
    [1, 1],
  ],
  8: [
    [0, 0],
    [1, 0],
    [0.5, 0.25],
    [0, 0.5],
    [1, 0.5],
    [0.5, 0.75],
    [0, 1],
    [1, 1],
  ],
  9: [
    [0, 0],
    [1, 0],
    [0, 1 / 3],
    [1, 1 / 3],
    [0.5, 0.5],
    [0, 2 / 3],
    [1, 2 / 3],
    [0, 1],
    [1, 1],
  ],
  10: [
    [0, 0],
    [1, 0],
    [0.5, 1 / 6],
    [0, 1 / 3],
    [1, 1 / 3],
    [0, 2 / 3],
    [1, 2 / 3],
    [0.5, 5 / 6],
    [0, 1],
    [1, 1],
  ],
}

function Face({ id, size }: { id: number; size: CardSize }) {
  const c = cards.cardOf(id)
  const { w, h } = CARD_SIZE[size]
  const ink = c.suit === 'H' || c.suit === 'D' ? RED : BLACK
  const rank = rankLabel(c.rank)
  const suit = SUIT_SYMBOL[c.suit]
  const idx = w * 0.26
  // The index: rank over a small suit, top-left and (turned round) bottom-right.
  const corner = (flip: boolean) => (
    <View
      style={[
        styles.corner,
        { width: w * 0.24 },
        flip ? { bottom: h * 0.02, right: w * 0.02, transform: [{ rotate: '180deg' }] } : { top: h * 0.02, left: w * 0.02 },
      ]}>
      <Text style={[styles.index, { color: ink, fontSize: idx, lineHeight: idx * 1.05, letterSpacing: rank === '10' ? -0.6 : 0 }]}>
        {rank}
      </Text>
      <Text style={{ color: ink, fontSize: idx * 0.72, lineHeight: idx * 0.78 }}>{suit}</Text>
    </View>
  )
  let middle
  if (c.rank >= 11) {
    // Picture cards: our own framed design (letter and suits), inside the index columns.
    middle = (
      <View style={[styles.court, { left: w * 0.26, right: w * 0.26, top: h * 0.12, bottom: h * 0.12, borderColor: ink }]}>
        <Text style={{ color: ink, fontSize: w * 0.18, lineHeight: w * 0.2 }}>{suit}</Text>
        <Text style={[styles.courtLetter, { color: ink, fontSize: w * 0.34, lineHeight: w * 0.38 }]}>{rank}</Text>
        <Text style={{ color: ink, fontSize: w * 0.18, lineHeight: w * 0.2, transform: [{ rotate: '180deg' }] }}>{suit}</Text>
      </View>
    )
  } else {
    const ace = c.rank === 1
    const pip = ace ? w * 0.46 : w * 0.21
    const area = { x: w * 0.33, y: h * 0.15, w: w * 0.34, h: h * 0.7 }
    middle = (PIPS[c.rank] ?? []).map(([px, py], i) => (
      <Text
        key={i}
        style={[
          styles.pip,
          {
            color: ink,
            fontSize: pip,
            lineHeight: pip * 1.15,
            width: pip * 1.3,
            left: area.x + px * area.w - pip * 0.65,
            top: area.y + py * area.h - pip * 0.6,
          },
          py > 0.5 && { transform: [{ rotate: '180deg' }] },
        ]}>
        {suit}
      </Text>
    ))
  }
  return (
    <>
      {middle}
      {corner(false)}
      {corner(true)}
    </>
  )
}

/** A card face up; tappable when onPress is given (your hand). */
export const PlayingCard = memo(function PlayingCard({ id, size = 'hand', selected, onPress }: PlayingCardProps) {
  const { w, h } = CARD_SIZE[size]
  const c = cards.cardOf(id)
  const card = (
    <View style={[styles.card, { width: w, height: h, borderRadius: w * 0.1 }, selected && styles.selected]}>
      <Face id={id} size={size} />
    </View>
  )
  if (!onPress) return card
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: !!selected }}
      accessibilityLabel={`${rankLabel(c.rank)}${SUIT_SYMBOL[c.suit]}`}
      onPress={onPress}>
      {card}
    </Pressable>
  )
})

/** The back of a card: a burgundy lattice in a cream frame. */
export function CardBack({ w, h, count }: { w: number; h: number; count?: number }) {
  const lines = []
  for (let x = -h; x < w + h; x += 5) {
    lines.push(<Line key={`a${x}`} x1={x} y1={0} x2={x + h} y2={h} stroke="rgba(255,255,255,0.22)" strokeWidth={0.8} />)
    lines.push(<Line key={`b${x}`} x1={x + h} y1={0} x2={x} y2={h} stroke="rgba(255,255,255,0.22)" strokeWidth={0.8} />)
  }
  return (
    <View style={[styles.card, styles.back, { width: w, height: h, borderRadius: w * 0.1 }]}>
      <Svg width={w - 6} height={h - 6} style={StyleSheet.absoluteFill as object}>
        <Rect x={0} y={0} width={w - 6} height={h - 6} rx={w * 0.07} fill="#8A1D2B" />
        {lines}
      </Svg>
      {count !== undefined ? (
        <View style={styles.countBadge}>
          <Text style={styles.count}>{count}</Text>
        </View>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#FFFEF9',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(0,0,0,0.35)',
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOpacity: 0.3,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 1 },
    elevation: 3,
  },
  selected: { borderColor: '#F2C94C', borderWidth: 2.5 },
  corner: { position: 'absolute', alignItems: 'center' },
  index: { fontFamily: font.score, writingDirection: 'ltr' },
  pip: { position: 'absolute', textAlign: 'center' },
  court: {
    position: 'absolute',
    borderWidth: 1,
    borderRadius: 3,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(242,201,76,0.12)',
  },
  courtLetter: { fontFamily: font.score },
  back: { padding: 3, backgroundColor: '#F6EFE0', alignItems: 'center', justifyContent: 'center' },
  countBadge: { backgroundColor: 'rgba(0,0,0,0.55)', borderRadius: 999, paddingHorizontal: 6, paddingVertical: 1 },
  count: { color: '#FFFFFF', fontFamily: font.score, fontSize: 14 },
})
