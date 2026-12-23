import { cards } from '@buraco/shared'
import { Image } from 'expo-image'
import { memo } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { font } from '@/theme/tokens'
import { CARD_BACKS, CARD_FACES } from './cardImages'
import { SUIT_SYMBOL, rankLabel } from './model'

/**
 * A traditional playing card (public-domain artwork, see assets/cards/README.md). Sizes keep the
 * real card's 5:7 shape: hand (your cards), pile (discard pile), meld (combinations on the table).
 */
export type CardSize = 'hand' | 'pile' | 'meld'

export const CARD_SIZE: Readonly<Record<CardSize, { w: number; h: number }>> = {
  hand: { w: 66, h: 92 },
  pile: { w: 56, h: 78 },
  meld: { w: 48, h: 67 },
}

export const FELT = '#1D5C40'

interface PlayingCardProps {
  readonly id: number
  readonly size?: CardSize
  readonly selected?: boolean
  readonly onPress?: () => void
  /** Exact size, when the table shrinks cards to fit (overrides size). */
  readonly dims?: { readonly w: number; readonly h: number }
}

/** A card face up; tappable when onPress is given. */
export const PlayingCard = memo(function PlayingCard({ id, size = 'hand', selected, onPress, dims }: PlayingCardProps) {
  const { w, h } = dims ?? CARD_SIZE[size]
  const c = cards.cardOf(id)
  const card = (
    <View style={[styles.card, { width: w, height: h, borderRadius: w * 0.07 }]}>
      <Image source={CARD_FACES[`${c.suit}${c.rank}`]} style={styles.fill} contentFit="fill" draggable={false} cachePolicy="memory" />
      {selected ? <View style={[styles.selected, { borderRadius: w * 0.07 }]} /> : null}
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

/** The back of a card, with an optional count (the stock). */
export function CardBack({ w, h, count }: { w: number; h: number; count?: number }) {
  return (
    <View style={[styles.card, { width: w, height: h, borderRadius: w * 0.07 }]}>
      <Image source={CARD_BACKS.red} style={styles.fill} contentFit="fill" draggable={false} cachePolicy="memory" />
      {count !== undefined ? (
        <View style={styles.countWrap}>
          <View style={styles.countBadge}>
            <Text style={styles.count}>{count}</Text>
          </View>
        </View>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#FFFFFF',
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOpacity: 0.3,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 1 },
    elevation: 3,
  },
  // No pointer events: on the web the browser would otherwise drag the picture instead of the card.
  fill: { width: '100%', height: '100%', pointerEvents: 'none' },
  selected: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    // One clear mark for a chosen card: a solid gold frame (no tint over the face).
    borderWidth: 3,
    borderColor: '#F2C94C',
  },
  countWrap: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  countBadge: { backgroundColor: 'rgba(0,0,0,0.6)', borderRadius: 999, paddingHorizontal: 7, paddingVertical: 1 },
  count: { color: '#FFFFFF', fontFamily: font.score, fontSize: 15 },
})
