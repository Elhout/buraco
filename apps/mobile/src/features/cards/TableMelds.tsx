import { cards } from '@buraco/shared'
import { useTranslation } from 'react-i18next'
import { useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { font } from '@/theme/tokens'
import {
  type CardTeam,
  type Staged,
  type StageTarget,
  type MeldFit,
  displayOrder,
  meldFit,
  squeezed,
  stagedPlayValid,
  thinStep,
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
  /** This side's share of the table (the team with more combinations gets more room). */
  weight?: number
}) {
  const { t } = useTranslation('cards')
  const melds = all.filter((m) => m.team === team)
  const plan = staged ?? []
  const empty = melds.length === 0 && !plan.some((p) => p.meld === 'new')
  // Shrink cards (then the overlap) so every combination shows without scrolling.
  const [area, setArea] = useState({ w: 0, h: 0 })
  const thinOf = (ids: readonly number[], kind: cards.MeldKind): number => squeezed(displayOrder(ids, kind)).filter(Boolean).length
  const boxes = [
    ...melds.map((m) => {
      const ids = [...m.cards, ...(plan.find((p) => p.meld === m.id)?.cards ?? [])]
      return { n: ids.length, tag: cards.isBuraco(m), thin: thinOf(ids, m.kind) }
    }),
    ...plan
      .filter((p) => p.meld === 'new')
      .map((p) => ({ n: p.cards.length, tag: false, thin: thinOf(p.cards, cards.analyzeMeld(p.cards)?.kind ?? 'set') })),
  ]
  const fit: MeldFit = area.w > 0 ? meldFit(boxes, area.w, area.h, BASE, { gap: 3, frame: 5 }) : { ...BASE, reveal: 18, dir: 'down' }
  return (
    <Pressable ref={zoneRef?.('side')} style={[styles.side, { flex: weight }]} collapsable={false} disabled={!onNew} onPress={onNew}>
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
                ref={zoneRef?.(`meld:${m.id}`)}
                collapsable={false}
                disabled={!onAddTo}
                onPress={() => onAddTo?.(m.id)}
                accessibilityLabel={onAddTo ? t('table.addHere') : undefined}
                style={[
                  styles.meld,
                  adding && (stagedPlayValid(all, adding) ? styles.ok : styles.bad),
                  buraco && (cards.isClean(m) ? styles.clean : styles.dirty),
                ]}>
                <MeldCards ids={displayOrder(shown, m.kind)} fit={fit} />
                {buraco ? (
                  // Never wider than the combination, so the fitting math holds.
                  <Text style={[styles.tag, { maxWidth: fit.dir === 'down' ? fit.w : undefined }]} numberOfLines={1}>
                    {t(cards.isClean(m) ? 'table.clean' : 'table.dirty')}
                  </Text>
                ) : null}
              </Pressable>
            )
          })}
          {plan.map((p, i) =>
            p.meld === 'new' ? (
              <Pressable
                key={`plan${i}`}
                ref={zoneRef?.(`planned:${i}`)}
                collapsable={false}
                disabled={!onAddTo}
                onPress={() => onAddTo?.({ planned: i })}
                style={[styles.meld, stagedPlayValid(all, p) ? styles.ok : styles.bad]}>
                <MeldCards ids={displayOrder(p.cards, cards.analyzeMeld(p.cards)?.kind ?? 'set')} fit={fit} />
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
function MeldCards({ ids, fit }: { ids: readonly number[]; fit: MeldFit }) {
  const down = fit.dir === 'down'
  const order = down ? [...ids].reverse() : ids
  // Each card sits past the one before by its corner, or by a sliver in the middle of a long one.
  const thin = squeezed(order)
  const offsets: number[] = []
  let at = 0
  for (let i = 0; i < order.length; i++) {
    offsets.push(at)
    at += thin[i] ? thinStep(fit.reveal) : fit.reveal
  }
  const spread = offsets[offsets.length - 1] ?? 0
  return (
    <View style={{ width: down ? fit.w : fit.w + spread, height: down ? fit.h + spread : fit.h }}>
      {order.map((id, i) => (
        <View key={id} style={[styles.card, down ? { top: offsets[i] } : { start: offsets[i], top: 0 }, { zIndex: i }]}>
          <PlayingCard id={id} dims={fit} />
        </View>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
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
