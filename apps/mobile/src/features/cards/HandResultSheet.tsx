import { cards } from '@buraco/shared'
import { useTranslation } from 'react-i18next'
import { StyleSheet, View } from 'react-native'
import { Button, Sheet, Stack, Text } from '@/components/ui'
import { formatNumber, formatSigned } from '@/lib/format'
import { color, space, teamColor } from '@/theme/tokens'

type Row = 'melded' | 'buracos' | 'closing' | 'noMorto' | 'inHand' | 'minimum'

/** After each hand: how each team scored, the new totals, and the winner once the game is decided. */
export function HandResultSheet({
  view,
  myTeam,
  onNext,
  onGameOver,
  gameOverLabel,
  onClose,
}: {
  view: cards.TableView
  myTeam: cards.CardTeam
  onNext: () => void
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
    minimum: (team) => r.minimumPenalty[team],
  }
  const rows = (Object.keys(value) as Row[]).filter((row) => value[row]('A') !== 0 || value[row]('B') !== 0)
  const handTotal = (team: cards.CardTeam): number => r.score[team].total + r.minimumPenalty[team]
  const title = view.winner
    ? t(view.winner === myTeam ? 'result.youWin' : 'result.theyWin')
    : r.end.reason === 'closed'
      ? t(r.end.team === myTeam ? 'result.weClosed' : 'result.theyClosed')
      : t('result.stockOut')
  return (
    <Sheet visible onClose={onClose} title={title}>
      <Stack gap={space.md}>
        {r.end.reason === 'buraco_of_twos' ? <Text variant="body">{t('result.twos')}</Text> : null}
        <View style={styles.row}>
          <View style={styles.label} />
          {teams.map((team, i) => (
            <Text key={team} variant="label" tone={teamColor(team)} style={styles.cell}>
              {t(i === 0 ? 'table.us' : 'table.them', { team })}
            </Text>
          ))}
        </View>
        {rows.map((row) => (
          <View key={row} style={styles.row}>
            <Text variant="body" tone={color.inkMuted} style={styles.label}>
              {t(`result.${row}`)}
            </Text>
            {teams.map((team) => (
              <Text key={team} variant="body" style={styles.cell}>
                {formatSigned(value[row](team))}
              </Text>
            ))}
          </View>
        ))}
        <View style={[styles.row, styles.rule]}>
          <Text variant="bodyStrong" style={styles.label}>
            {t('result.hand')}
          </Text>
          {teams.map((team) => (
            <Text key={team} variant="bodyStrong" style={styles.cell}>
              {formatSigned(handTotal(team))}
            </Text>
          ))}
        </View>
        <View style={styles.row}>
          <Text variant="bodyStrong" style={styles.label}>
            {t('result.total')}
          </Text>
          {teams.map((team) => (
            <Text key={team} variant="scoreSm" tone={teamColor(team)} style={styles.cell}>
              {formatNumber(view.totals[team])}
            </Text>
          ))}
        </View>
        {view.winner ? (
          <Button label={gameOverLabel} size="lg" block onPress={onGameOver} />
        ) : (
          <Button label={t('result.nextHand')} size="lg" block onPress={onNext} />
        )}
      </Stack>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  label: { flex: 1 },
  cell: { width: 80, textAlign: 'center' },
  rule: { borderTopWidth: 1, borderTopColor: color.line, paddingTop: space.sm },
})
