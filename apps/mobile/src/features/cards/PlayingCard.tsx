import { cards } from '@buraco/shared'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { color, font, radius } from '@/theme/tokens'
import { SUIT_SYMBOL, rankLabel } from './practice'

/**
 * Our own card face: paper card, rank in the corner, a big suit in the middle. Red suits use the
 * team-A red, black suits the ink colour. The 2 (wild) gets a small star. Faces always use Latin
 * ranks, like the A/B team labels.
 */
export type CardSize = 'hand' | 'table'

const SIZE: Readonly<Record<CardSize, { w: number; h: number; rank: number; suit: number }>> = {
  hand: { w: 54, h: 78, rank: 17, suit: 26 },
  table: { w: 30, h: 42, rank: 11, suit: 13 },
}

const RED = '#B3261E'
const BLACK = '#1C1B1A'

interface PlayingCardProps {
  readonly id: number
  readonly size?: CardSize
  readonly selected?: boolean
  readonly dimmed?: boolean
  readonly onPress?: () => void
  readonly accessibilityLabel?: string
}

export function PlayingCard({ id, size = 'hand', selected, dimmed, onPress, accessibilityLabel }: PlayingCardProps) {
  const c = cards.cardOf(id)
  const s = SIZE[size]
  const ink = c.suit === 'H' || c.suit === 'D' ? RED : BLACK
  const label = `${rankLabel(c.rank)}${SUIT_SYMBOL[c.suit]}`
  const face = (
    <View
      style={[
        styles.card,
        { width: s.w, height: s.h },
        selected && styles.selected,
        dimmed && styles.dimmed,
        size === 'hand' && selected && { transform: [{ translateY: -14 }] },
      ]}>
      <Text style={[styles.rank, { color: ink, fontSize: s.rank, lineHeight: s.rank + 2 }]}>
        {rankLabel(c.rank)}
        {c.rank === 2 ? '★' : ''}
      </Text>
      <Text style={[styles.suit, { color: ink, fontSize: s.suit, lineHeight: s.suit + 4 }]}>{SUIT_SYMBOL[c.suit]}</Text>
    </View>
  )
  if (!onPress) return face
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: !!selected }}
      accessibilityLabel={accessibilityLabel ?? label}
      onPress={onPress}>
      {face}
    </Pressable>
  )
}

/** The back of a card, for the stock and the mortos, with an optional count. */
export function CardBack({ size = 'table', count }: { size?: CardSize; count?: number }) {
  const s = SIZE[size]
  return (
    <View style={[styles.card, styles.back, { width: s.w, height: s.h }]}>
      <View style={styles.backInner}>{count !== undefined ? <Text style={[styles.count, { fontSize: s.rank }]}>{count}</Text> : null}</View>
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#FFFDF8',
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: 'rgba(0,0,0,0.18)',
    paddingHorizontal: 3,
    paddingTop: 2,
    justifyContent: 'space-between',
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 1 },
    elevation: 2,
  },
  selected: { borderColor: color.accent, borderWidth: 2 },
  dimmed: { opacity: 0.35 },
  rank: { fontFamily: font.score, alignSelf: 'flex-start', writingDirection: 'ltr' },
  suit: { alignSelf: 'center', marginBottom: 2 },
  back: { backgroundColor: '#1F5A43', padding: 3 },
  backInner: {
    flex: 1,
    borderRadius: radius.sm - 2,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  count: { color: '#FFFFFF', fontFamily: font.score },
})
