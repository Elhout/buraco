import { cards } from '@buraco/shared'
import { useTranslation } from 'react-i18next'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import Animated, { FadeIn, ZoomIn } from 'react-native-reanimated'
import { formatNumber, formatSigned } from '@/lib/format'
import { font } from '@/theme/tokens'

type Row = 'melded' | 'buracos' | 'closing' | 'noMorto' | 'inHand' | 'noBuraco' | 'minimum'

/** After each hand: how each team scored, the new totals, and the winner once the game is decided. */
export function HandResultSheet({
  view,
  myTeam,
  onNext,
  canDeal = true,
  onGameOver,
  gameOverLabel,
  onClose,
}: {
  view: cards.TableView
  myTeam: cards.CardTeam
  onNext: () => void
  /** False for someone watching: they cannot deal the next hand (the summary only closes). */
  canDeal?: boolean
  onGameOver: () => void
  gameOverLabel: string
  onClose: () => void
}) {
  const { t } = useTranslation('cards')
  const r = view.results[view.results.length - 1]
  if (!r) return null
  const theirTeam: cards.CardTeam = myTeam === 'A' ? 'B' : 'A'
  const teams = [myTeam, theirTeam] as const
  const value: Readonly<Record<Row, (team: cards.CardTeam) => number>> = {
    melded: (team) => r.score[team].melded,
    buracos: (team) => r.score[team].buracoBonus,
    closing: (team) => r.score[team].closing,
    noMorto: (team) => r.score[team].noMorto,
    inHand: (team) => r.score[team].inHand,
    // No buraco at all: the hand is worth exactly −200 and the lines above do not count (struck through).
    noBuraco: (team) => (r.score[team].noBuraco ? cards.NO_BURACO_SCORE : 0),
    minimum: (team) => r.minimumPenalty[team],
  }
  const rows = (Object.keys(value) as Row[]).filter((row) => value[row]('A') !== 0 || value[row]('B') !== 0)
  const handTotal = (team: cards.CardTeam): number => r.score[team].total + r.minimumPenalty[team]
  const title = view.winner
    ? t(view.winner === myTeam ? 'result.youWin' : 'result.theyWin')
    : r.end.reason === 'closed'
      ? t(r.end.team === myTeam ? 'result.weClosed' : 'result.theyClosed')
      : t('result.stockOut')
  // Shown over the table (dimmed behind), in the table's colours, so the end of a hand feels part
  // of the game: it fades in, and "Look at the table" closes it to see how the hand ended.
  return (
    <Animated.View entering={FadeIn.duration(220)} style={styles.backdrop}>
      <Animated.View entering={ZoomIn.duration(240)} style={styles.panel}>
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          <Text style={[styles.title, view.winner && styles.titleWin]}>{title}</Text>
          {r.end.reason === 'buraco_of_twos' ? <Text style={styles.note}>{t('result.twos')}</Text> : null}
          <View style={styles.row}>
            <View style={styles.label} />
            {teams.map((team, i) => (
              <Text key={team} style={[styles.head, { color: TEAM_TINT[team] }]}>
                {t(i === 0 ? 'table.us' : 'table.them', { team })}
              </Text>
            ))}
          </View>
          {rows.map((row) => (
            <View key={row} style={styles.row}>
              <Text style={styles.label}>{t(`result.${row}`)}</Text>
              {teams.map((team) => (
                <Text
                  key={team}
                  style={[
                    styles.cell,
                    value[row](team) < 0 && styles.minus,
                    r.score[team].noBuraco && row !== 'noBuraco' && row !== 'minimum' && styles.void,
                  ]}>
                  {formatSigned(value[row](team))}
                </Text>
              ))}
            </View>
          ))}
          <View style={[styles.row, styles.rule]}>
            <Text style={[styles.label, styles.strong]}>{t('result.hand')}</Text>
            {teams.map((team) => (
              <Text key={team} style={[styles.cell, styles.strong]}>
                {formatSigned(handTotal(team))}
              </Text>
            ))}
          </View>
          <View style={styles.row}>
            <Text style={[styles.label, styles.strong]}>{t('result.total')}</Text>
            {teams.map((team) => (
              <Text key={team} style={[styles.total, { color: TEAM_TINT[team] }]}>
                {formatNumber(view.totals[team])}
              </Text>
            ))}
          </View>
          <View style={styles.buttons}>
            <Pressable
              accessibilityRole="button"
              onPress={onClose}
              style={({ pressed }) => [styles.button, styles.light, pressed && styles.pressed]}>
              <Text style={styles.buttonText}>{t('result.seeTable')}</Text>
            </Pressable>
            {view.winner || canDeal ? (
              <Pressable
                accessibilityRole="button"
                testID="result-next"
                onPress={view.winner ? onGameOver : onNext}
                style={({ pressed }) => [styles.button, styles.gold, pressed && styles.pressed]}>
                <Text style={[styles.buttonText, styles.goldText]}>{view.winner ? gameOverLabel : t('result.nextHand')}</Text>
              </Pressable>
            ) : null}
          </View>
        </ScrollView>
      </Animated.View>
    </Animated.View>
  )
}

const TEAM_TINT: Readonly<Record<cards.CardTeam, string>> = { A: '#F2A27A', B: '#9DC1EC' }
const ON = '#F4EFE2'

const styles = StyleSheet.create({
  backdrop: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    start: 0,
    end: 0,
    backgroundColor: 'rgba(6,20,13,0.72)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 12,
  },
  panel: {
    width: '100%',
    maxWidth: 460,
    maxHeight: '100%',
    backgroundColor: '#1B4A34',
    borderRadius: 18,
    borderWidth: 2,
    borderColor: 'rgba(242,201,76,0.55)',
  },
  content: { padding: 16, gap: 6 },
  title: { color: ON, fontFamily: font.semibold, fontSize: 18, textAlign: 'center', marginBottom: 4 },
  titleWin: { color: '#F2C94C', fontSize: 22 },
  note: { color: ON, fontFamily: font.regular, fontSize: 13, textAlign: 'center' },
  row: { flexDirection: 'row', alignItems: 'center' },
  label: { flex: 1, color: 'rgba(244,239,226,0.72)', fontFamily: font.regular, fontSize: 13 },
  head: { width: 84, textAlign: 'center', fontFamily: font.semibold, fontSize: 12 },
  cell: { width: 84, textAlign: 'center', color: ON, fontFamily: font.medium, fontSize: 13 },
  minus: { color: '#FFB4A9' },
  void: { color: 'rgba(244,239,226,0.35)', textDecorationLine: 'line-through' },
  strong: { color: ON, fontFamily: font.semibold },
  total: { width: 84, textAlign: 'center', fontFamily: font.score, fontSize: 22 },
  rule: { borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.15)', paddingTop: 6, marginTop: 2 },
  buttons: { flexDirection: 'row', gap: 10, marginTop: 10 },
  button: { flex: 1, alignItems: 'center', paddingVertical: 11, borderRadius: 999 },
  light: { backgroundColor: 'rgba(255,255,255,0.12)' },
  gold: { backgroundColor: '#F2C94C' },
  pressed: { opacity: 0.8 },
  buttonText: { color: ON, fontFamily: font.semibold, fontSize: 14 },
  goldText: { color: '#1E1A10' },
})
