import { cards } from '@buraco/shared'
import { useTranslation } from 'react-i18next'
import { Pressable, StyleSheet, View } from 'react-native'
import { Text } from '@/components/ui'
import { color, radius, space, teamColor } from '@/theme/tokens'
import { PlayingCard } from './PlayingCard'
import { type CardTeam, type Staged, displayOrder, stagedPlayValid } from './practice'

/**
 * One team's combinations on the table. On your team's side, tapping a combination adds your
 * selected cards to it (planned until you confirm); planned new combinations show dashed.
 */
export function TableMelds({
  hand,
  team,
  staged,
  onAddTo,
}: {
  hand: cards.HandState
  team: CardTeam
  staged?: Staged
  onAddTo?: (meldId: number) => void
}) {
  const { t } = useTranslation('cards')
  const melds = hand.melds.filter((m) => m.team === team)
  const planned = (staged ?? []).filter((p) => p.meld === 'new')
  return (
    <View style={[styles.area, { borderColor: teamColor(team) }]}>
      <Text variant="label" tone={teamColor(team)}>
        {t(team === 'A' ? 'table.us' : 'table.them')}
      </Text>
      {melds.length === 0 && planned.length === 0 ? (
        <Text variant="caption" tone={color.inkFaint}>
          {t('table.noMelds')}
        </Text>
      ) : null}
      <View style={styles.wrap}>
        {melds.map((m) => {
          const adding = staged?.find((p) => p.meld === m.id)
          const shown = adding ? [...m.cards, ...adding.cards] : m.cards
          const buraco = cards.isBuraco(m)
          return (
            <Pressable
              key={m.id}
              disabled={!onAddTo}
              onPress={() => onAddTo?.(m.id)}
              accessibilityRole={onAddTo ? 'button' : undefined}
              accessibilityLabel={onAddTo ? t('table.addHere') : undefined}
              style={({ pressed }) => [
                styles.meld,
                adding && (stagedPlayValid(hand, adding) ? styles.plannedOk : styles.plannedBad),
                pressed && styles.pressed,
              ]}>
              <View style={styles.cards}>
                {displayOrder(shown, m.kind).map((id, i) => (
                  <View key={id} style={i > 0 && styles.overlap}>
                    <PlayingCard id={id} size="table" />
                  </View>
                ))}
              </View>
              {buraco ? (
                <Text variant="caption" tone={cards.isClean(m) ? color.success : color.warning}>
                  {t(cards.isClean(m) ? 'table.clean' : 'table.dirty')}
                </Text>
              ) : null}
            </Pressable>
          )
        })}
        {planned.map((p, i) => (
          <View key={`p${i}`} style={[styles.meld, stagedPlayValid(hand, p) ? styles.plannedOk : styles.plannedBad]}>
            <View style={styles.cards}>
              {displayOrder(p.cards, cards.analyzeMeld(p.cards)?.kind ?? 'set').map((id, j) => (
                <View key={id} style={j > 0 && styles.overlap}>
                  <PlayingCard id={id} size="table" />
                </View>
              ))}
            </View>
          </View>
        ))}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  area: { gap: space.xs, padding: space.sm, borderRadius: radius.md, borderWidth: 1, borderStyle: 'solid' },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  meld: { padding: space.xxs, borderRadius: radius.sm, borderWidth: 1, borderColor: 'transparent', alignItems: 'flex-start', gap: 2 },
  cards: { flexDirection: 'row' },
  overlap: { marginStart: -14 },
  plannedOk: { borderColor: color.accent, borderStyle: 'dashed' },
  plannedBad: { borderColor: color.danger, borderStyle: 'dashed' },
  pressed: { backgroundColor: color.raised },
})
