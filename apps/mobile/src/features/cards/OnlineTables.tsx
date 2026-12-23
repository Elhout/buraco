import { router } from 'expo-router'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable, StyleSheet, View } from 'react-native'
import { Button, Card, ErrorText, Segmented, Stack, Text } from '@/components/ui'
import { useUserId } from '@/features/auth/SessionProvider'
import { useClubMembers } from '@/features/clubs/members'
import { useCurrentClub } from '@/features/clubs/ClubProvider'
import { color, radius, space, teamColor } from '@/theme/tokens'
import { type CardTableRow, REPLAY_DAYS, TURN_SECONDS, type TurnSeconds, createTable, useOpenTables, useRecentTables } from './api'

/** The Cards tab's club tables: open a new one, or join one that is waiting or being played. */
export function OnlineTables() {
  const { t } = useTranslation('cards')
  const { club } = useCurrentClub()
  const me = useUserId()
  const tables = useOpenTables(club.id)
  const recent = useRecentTables(club.id)
  const { nameOf } = useClubMembers(club.id)
  const [creating, setCreating] = useState(false)
  const [timer, setTimer] = useState<'off' | `${TurnSeconds}`>('30')
  const [error, setError] = useState<unknown>(null)

  const open = async (): Promise<void> => {
    setCreating(true)
    setError(null)
    try {
      const id = await createTable(club.id, timer === 'off' ? null : (Number(timer) as TurnSeconds))
      router.push({ pathname: '/cards/table/[id]', params: { id } })
    } catch (e) {
      setError(e)
    } finally {
      setCreating(false)
    }
  }

  return (
    <Card>
      <Stack gap={space.md}>
        <Text variant="title">{t('online.title')}</Text>
        <Text variant="body" tone={color.inkMuted}>
          {t('online.body')}
        </Text>
        {(tables.data ?? []).map((row) => (
          <TableRowItem key={row.id} row={row} me={me} nameOf={nameOf} />
        ))}
        {tables.data && tables.data.length === 0 ? (
          <Text variant="label" tone={color.inkFaint}>
            {t('online.none')}
          </Text>
        ) : null}
        <ErrorText error={error ?? tables.error} />
        <Text variant="label" tone={color.inkMuted}>
          {t('online.turnTime')}
        </Text>
        <Segmented
          value={timer}
          options={[
            { value: 'off', label: t('online.noTimer') },
            ...TURN_SECONDS.map((s) => ({ value: `${s}` as const, label: t('online.seconds', { n: s }) })),
          ]}
          onChange={setTimer}
        />
        <Button label={t('online.new')} variant="secondary" block loading={creating} onPress={() => void open()} />
        {recent.data && recent.data.length > 0 ? (
          <Stack gap={space.sm}>
            <Text variant="label" tone={color.inkMuted}>
              {t('replay.recent', { n: REPLAY_DAYS })}
            </Text>
            {recent.data.map((row) => (
              <RecentRow key={row.id} row={row} nameOf={nameOf} />
            ))}
          </Stack>
        ) : null}
      </Stack>
    </Card>
  )
}

/** A game played in the last few days: tap to replay it with every player's cards. */
function RecentRow({ row, nameOf }: { row: CardTableRow; nameOf: (id: string) => string }) {
  const { t } = useTranslation('cards')
  const team = (seats: readonly number[]) =>
    row.seats
      .filter((s) => seats.includes(s.seat))
      .map((s) => nameOf(s.userId))
      .join(' & ') || '—'
  const totals = row.view?.totals ?? { A: 0, B: 0 }
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push({ pathname: '/cards/replay/[id]', params: { id: row.id } })}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: color.raised }]}>
      <View style={styles.teams}>
        <Text variant="label" tone={teamColor('A')} numberOfLines={1}>
          A · {team([0, 2])} · {totals.A}
        </Text>
        <Text variant="label" tone={teamColor('B')} numberOfLines={1}>
          B · {team([1, 3])} · {totals.B}
        </Text>
      </View>
      <Text variant="caption" tone={color.accent}>
        {row.status === 'finished' && row.view?.winner ? t('replay.rowWon', { team: row.view.winner }) : t('replay.rowEnded')} ·{' '}
        {t('replay.open')}
      </Text>
    </Pressable>
  )
}

function TableRowItem({ row, me, nameOf }: { row: CardTableRow; me: string; nameOf: (id: string) => string }) {
  const { t } = useTranslation('cards')
  const seated = row.seats.some((s) => s.userId === me)
  const team = (seats: readonly number[]) =>
    row.seats
      .filter((s) => seats.includes(s.seat))
      .map((s) => nameOf(s.userId))
      .join(' & ') || '—'
  const state =
    row.status === 'waiting'
      ? t('online.waiting', { count: 4 - row.seats.length, n: 4 - row.seats.length })
      : t('online.playing', { a: row.view?.totals.A ?? 0, b: row.view?.totals.B ?? 0 })
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push({ pathname: '/cards/table/[id]', params: { id: row.id } })}
      style={({ pressed }) => [styles.row, seated && styles.mine, pressed && { backgroundColor: color.raised }]}>
      <View style={styles.teams}>
        <Text variant="label" tone={teamColor('A')} numberOfLines={1}>
          A · {team([0, 2])}
        </Text>
        <Text variant="label" tone={teamColor('B')} numberOfLines={1}>
          B · {team([1, 3])}
        </Text>
      </View>
      <Text variant="caption" tone={color.inkMuted}>
        {seated ? t('online.yourTable') : state}
        {row.turnSeconds ? ` · ${t('online.seconds', { n: row.turnSeconds })}` : ''}
      </Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  row: { padding: space.sm, borderRadius: radius.md, borderWidth: 1, borderColor: color.line, gap: space.xxs },
  mine: { borderColor: color.accent },
  teams: { gap: 2 },
})
