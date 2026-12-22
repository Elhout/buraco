import { useTranslation } from 'react-i18next'
import { StyleSheet, View } from 'react-native'
import { Button, Sheet, Stack, Text } from '@/components/ui'
import { formatNumber, formatSigned } from '@/lib/format'
import { color, space, teamColor } from '@/theme/tokens'
import type { CardTeam, PracticeMatch } from './practice'

/** After each hand: how each team scored, the new totals, and the winner once the match is decided. */
export function HandResultSheet({ match, onNext, onRestart }: { match: PracticeMatch; onNext: () => void; onRestart: () => void }) {
  const { t } = useTranslation('cards')
  const r = match.results[match.results.length - 1]
  if (!r) return null
  const rows: readonly { key: 'melded' | 'buracos' | 'closing' | 'noMorto' | 'inHand' | 'minimum'; value: (team: CardTeam) => number }[] = [
    { key: 'melded', value: (team) => r.score[team].melded },
    { key: 'buracos', value: (team) => r.score[team].buracoBonus },
    { key: 'closing', value: (team) => r.score[team].closing },
    { key: 'noMorto', value: (team) => r.score[team].noMorto },
    { key: 'inHand', value: (team) => r.score[team].inHand },
    { key: 'minimum', value: (team) => r.minimumPenalty[team] },
  ]
  const handTotal = (team: CardTeam): number => r.score[team].total + r.minimumPenalty[team]
  const title = match.winner
    ? t(match.winner === 'A' ? 'result.youWin' : 'result.theyWin')
    : r.end.reason === 'closed'
      ? t(r.end.team === 'A' ? 'result.weClosed' : 'result.theyClosed')
      : t('result.stockOut')
  return (
    <Sheet visible onClose={match.winner ? onRestart : onNext} title={title}>
      <Stack gap={space.md}>
        {r.end.reason === 'buraco_of_twos' ? <Text variant="body">{t('result.twos')}</Text> : null}
        <View style={styles.row}>
          <Text variant="label" style={styles.label} />
          <Text variant="label" tone={teamColor('A')} style={styles.cell}>
            {t('table.us')}
          </Text>
          <Text variant="label" tone={teamColor('B')} style={styles.cell}>
            {t('table.them')}
          </Text>
        </View>
        {rows
          .filter((row) => row.value('A') !== 0 || row.value('B') !== 0)
          .map((row) => (
            <View key={row.key} style={styles.row}>
              <Text variant="body" tone={color.inkMuted} style={styles.label}>
                {t(`result.${row.key}`)}
              </Text>
              <Text variant="body" style={styles.cell}>
                {formatSigned(row.value('A'))}
              </Text>
              <Text variant="body" style={styles.cell}>
                {formatSigned(row.value('B'))}
              </Text>
            </View>
          ))}
        <View style={[styles.row, styles.rule]}>
          <Text variant="bodyStrong" style={styles.label}>
            {t('result.hand')}
          </Text>
          <Text variant="bodyStrong" style={styles.cell}>
            {formatSigned(handTotal('A'))}
          </Text>
          <Text variant="bodyStrong" style={styles.cell}>
            {formatSigned(handTotal('B'))}
          </Text>
        </View>
        <View style={styles.row}>
          <Text variant="bodyStrong" style={styles.label}>
            {t('result.total')}
          </Text>
          <Text variant="scoreSm" tone={teamColor('A')} style={styles.cell}>
            {formatNumber(match.totals.A)}
          </Text>
          <Text variant="scoreSm" tone={teamColor('B')} style={styles.cell}>
            {formatNumber(match.totals.B)}
          </Text>
        </View>
        {match.winner ? (
          <Button label={t('result.playAgain')} size="lg" block onPress={onRestart} />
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
  cell: { width: 72, textAlign: 'center' },
  rule: { borderTopWidth: 1, borderTopColor: color.line, paddingTop: space.sm },
})
