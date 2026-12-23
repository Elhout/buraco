import { cards } from '@buraco/shared'
import { useTranslation } from 'react-i18next'
import { useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import Animated, { FadeIn, ZoomIn } from 'react-native-reanimated'
import { font } from '@/theme/tokens'
import {
  type CardTeam,
  type Staged,
  type StageTarget,
  type MeldFit,
  displayOrder,
  meldFit,
  SUIT_SYMBOL,
  rankLabel,
  stagedPlayValid,
} from './model'
import { CARD_SIZE, PlayingCard } from './PlayingCard'

/** A drop target's native view (it can measure itself on screen). */
export type ZoneView = { measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => void }
/** Registers a drop target's view so a dragged card can find it. */
export type ZoneRef = (key: string) => (view: ZoneView | null) => void

/** How much of each stacked card shows: its corner index. */
const BASE = CARD_SIZE.meld
export const ON_FELT = '#F4EFE2'
export const ON_FELT_MUTED = 'rgba(244,239,226,0.68)'

/**
 * One team's side of the table: its combinations, overlapped so each card's corner shows. On your
 * side, combinations are drop targets (and tappable with cards selected); cards you are still
 * planning show in dashed frames until you lay them down.
 */
export function TableMelds({
  melds: all,
  team,
  label,
  staged,
  onAddTo,
  onNew,
  zoneRef,
  anchorRef,
  arrive,
  weight = 1,
}: {
  melds: readonly cards.TableMeld[]
  team: CardTeam
  label: string
  staged?: Staged
  onAddTo?: (target: StageTarget) => void
  /** Tap your side (not a combination) to lay the selected cards down as a new combination. */
  onNew?: () => void
  zoneRef?: ZoneRef
  /** Registers each combination (and the side) as a place cards fly to. */
  anchorRef?: ZoneRef
  /** Cards still flying in: each shows in its place once it lands (card → wait in ms). */
  arrive?: ReadonlyMap<number, number>
  /** This side's share of the table (the team with more combinations gets more room). */
  weight?: number
}) {
  const { t } = useTranslation('cards')
  const melds = all.filter((m) => m.team === team)
  const plan = staged ?? []
  const empty = melds.length === 0 && !plan.some((p) => p.meld === 'new')
  // Shrink cards (then the overlap) so every combination shows without scrolling.
  const [area, setArea] = useState({ w: 0, h: 0 })
  const boxes = [
    ...melds.map((m) => ({ n: m.cards.length + (plan.find((p) => p.meld === m.id)?.cards.length ?? 0), tag: cards.isBuraco(m) })),
    ...plan.filter((p) => p.meld === 'new').map((p) => ({ n: p.cards.length, tag: false })),
  ]
  const fit: MeldFit = area.w > 0 ? meldFit(boxes, area.w, area.h, BASE, { gap: 3, frame: 5 }) : { ...BASE, reveal: 18, dir: 'down' }
  return (
    <Pressable
      ref={both(zoneRef?.('side'), anchorRef?.(`side:${team}`))}
      testID={`side-${team}`}
      style={[styles.side, { flex: weight }]}
      collapsable={false}
      disabled={!onNew}
      onPress={onNew}>
      <Text style={styles.label}>{label}</Text>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.fill}
        showsVerticalScrollIndicator={false}
        onLayout={(e) => setArea({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
        {/* Anywhere on your side (not on a combination) lays the selected cards down as a new one. */}
        <Pressable style={[styles.wrap, { minHeight: area.h }]} disabled={!onNew} onPress={onNew}>
          {empty ? <Text style={styles.empty}>{t(zoneRef ? 'table.dropHere' : 'table.noMelds')}</Text> : null}
          {melds.map((m) => {
            const adding = plan.find((p) => p.meld === m.id)
            const shown = adding ? [...m.cards, ...adding.cards] : m.cards
            const buraco = cards.isBuraco(m)
            return (
              <Pressable
                key={m.id}
                ref={both(zoneRef?.(`meld:${m.id}`), anchorRef?.(`meld:${m.id}`))}
                testID={`meld-${m.id}`}
                collapsable={false}
                disabled={!onAddTo}
                onPress={() => onAddTo?.(m.id)}
                accessibilityLabel={onAddTo ? t('table.addHere') : undefined}
                style={[
                  styles.meld,
                  adding && (stagedPlayValid(all, adding) ? styles.ok : styles.bad),
                  buraco && (cards.isClean(m) ? styles.clean : styles.dirty),
                ]}>
                <MeldCards ids={displayOrder(shown, m.kind)} fit={fit} arrive={arrive} />
                {buraco ? (
                  // Never wider than the combination, so the fitting math holds. It pops in when the buraco is made.
                  <Animated.Text
                    entering={ZoomIn.duration(260).delay(arrive && arrive.size > 0 ? 260 : 0)}
                    style={[styles.tag, { maxWidth: fit.dir === 'down' ? fit.w : undefined }]}
                    numberOfLines={1}>
                    {t(cards.isClean(m) ? 'table.clean' : 'table.dirty')}
                  </Animated.Text>
                ) : null}
              </Pressable>
            )
          })}
          {plan.map((p, i) =>
            p.meld === 'new' ? (
              <Pressable
                key={`plan${i}`}
                ref={zoneRef?.(`planned:${i}`)}
                testID={`planned-${i}`}
                collapsable={false}
                disabled={!onAddTo}
                onPress={() => onAddTo?.({ planned: i })}
                style={[styles.meld, stagedPlayValid(all, p) ? styles.ok : styles.bad]}>
                <MeldCards ids={displayOrder(p.cards, cards.analyzeMeld(p.cards)?.kind ?? 'set')} fit={fit} arrive={arrive} />
              </Pressable>
            ) : null,
          )}
        </Pressable>
      </ScrollView>
    </Pressable>
  )
}

/**
 * One combination, overlapped so each card's corner shows: stacked downward with the highest card
 * on top (as on a real table), or spread across from low to high.
 */
function MeldCards({ ids, fit, arrive }: { ids: readonly number[]; fit: MeldFit; arrive?: ReadonlyMap<number, number> }) {
  const down = fit.dir === 'down'
  const order = down ? [...ids].reverse() : ids
  const spread = fit.reveal * (ids.length - 1)
  const labelSize = Math.max(9, Math.min(15, fit.reveal - 2))
  return (
    <View style={{ width: down ? fit.w : fit.w + spread, height: down ? fit.h + spread : fit.h }}>
      {order.map((id, i) => {
        const c = cards.cardOf(id)
        const covered = down && i < order.length - 1
        // A card still in the air shows here once it lands; cards already on the table never blink.
        const wait = arrive?.get(id)
        return (
          <Animated.View
            key={id}
            entering={wait === undefined ? undefined : FadeIn.duration(120).delay(wait)}
            style={[styles.card, down ? { top: i * fit.reveal } : { start: i * fit.reveal, top: 0 }, { zIndex: i }]}>
            <PlayingCard id={id} dims={fit} />
            {covered ? (
              // A covered card's strip says plainly what it is: rank and suit, in the suit's colour.
              <View style={[styles.strip, { height: fit.reveal, borderTopLeftRadius: fit.w * 0.07, borderTopRightRadius: fit.w * 0.07 }]}>
                <Text
                  style={[
                    styles.stripText,
                    { fontSize: labelSize, lineHeight: fit.reveal, color: c.suit === 'H' || c.suit === 'D' ? RED : BLACK },
                  ]}
                  numberOfLines={1}>
                  {rankLabel(c.rank)}
                  {SUIT_SYMBOL[c.suit]}
                </Text>
              </View>
            ) : null}
          </Animated.View>
        )
      })}
    </View>
  )
}

/** One ref callback for a view that is both a drop target and a place cards fly to. */
const both =
  (a?: (v: ZoneView | null) => void, b?: (v: ZoneView | null) => void) =>
  (v: ZoneView | null): void => {
    a?.(v)
    b?.(v)
  }

const RED = '#C8102E'
const BLACK = '#161616'

const styles = StyleSheet.create({
  strip: {
    position: 'absolute',
    top: 0,
    start: 0,
    end: 0,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(0,0,0,0.25)',
    paddingHorizontal: 3,
  },
  stripText: { fontFamily: font.semibold, includeFontPadding: false },
  side: { flex: 1, paddingHorizontal: 8, paddingVertical: 4, minHeight: 70 },
  label: { color: ON_FELT_MUTED, fontFamily: font.medium, fontSize: 11, marginBottom: 2 },
  scroll: { flex: 1 },
  fill: { flexGrow: 1 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 3, alignItems: 'flex-start', paddingBottom: 4 },
  empty: { color: 'rgba(244,239,226,0.4)', fontFamily: font.regular, fontSize: 12, paddingVertical: 14 },
  meld: { padding: 1, borderRadius: 6, borderWidth: 1.5, borderColor: 'transparent', alignItems: 'center' },
  // Cards you are placing: a solid gold frame once they make a combination, a white dashed one
  // while more cards are needed (never red: nothing is wrong yet).
  ok: { borderColor: '#F2C94C', borderStyle: 'solid', borderWidth: 2 },
  bad: { borderColor: 'rgba(255,255,255,0.75)', borderStyle: 'dashed', borderWidth: 2 },
  clean: { backgroundColor: 'rgba(242,201,76,0.22)' },
  dirty: { backgroundColor: 'rgba(255,255,255,0.10)' },
  card: { position: 'absolute', start: 0 },
  tag: { color: ON_FELT, fontFamily: font.medium, fontSize: 9, lineHeight: 12, marginTop: 1 },
})
