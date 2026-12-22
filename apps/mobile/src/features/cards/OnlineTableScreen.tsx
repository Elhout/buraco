import { cards } from '@buraco/shared'
import { router, useLocalSearchParams } from 'expo-router'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable, StyleSheet, View } from 'react-native'
import { Banner, Button, ErrorText, Screen, Sheet, Stack, Text } from '@/components/ui'
import { BackButton } from '@/features/auth/screens/BackButton'
import { useUserId } from '@/features/auth/SessionProvider'
import { useClubMembers } from '@/features/clubs/members'
import { useCurrentClub } from '@/features/clubs/ClubProvider'
import { useConnectionAlert } from '@/lib/realtime'
import { color, radius, space, teamColor } from '@/theme/tokens'
import { type CardTableRow, endTable, leaveTable, sitAt, useCardTable, useTableActions } from './api'
import { CardTable } from './CardTable'

/**
 * /cards/table/[id]: an online table. Waiting: pick a seat (seats 0 and 2 are team A, 1 and 3
 * team B); anyone seated starts once all four are in. Playing: the card table from your seat,
 * every move checked by the server.
 */
export function OnlineTableScreen() {
  const { t } = useTranslation('cards')
  const { id } = useLocalSearchParams<{ id: string }>()
  const tableId = id ?? ''
  const me = useUserId()
  const { club } = useCurrentClub()
  const { nameOf } = useClubMembers(club.id)
  const { table, hand, realtime } = useCardTable(tableId)
  const act = useTableActions(tableId)
  const down = useConnectionAlert(realtime)
  const [ending, setEnding] = useState(false)

  const header = <BackButton label={t('back')} fallback="/cards" />
  const row = table.data
  if (!row) {
    return (
      <Screen>
        {header}
        {table.isLoading ? null : <Text variant="body">{t('online.notFound')}</Text>}
        <ErrorText error={table.error} />
      </Screen>
    )
  }

  const mySeat = row.seats.find((s) => s.userId === me)?.seat ?? null
  const notice = down ? <Banner tone="warning">{t('online.reconnecting')}</Banner> : null
  const endButton =
    row.status === 'waiting' || row.status === 'playing' ? (
      <Button label={t('online.end')} variant="quiet" onPress={() => setEnding(true)} />
    ) : null
  const endSheet = (
    <EndTableSheet
      visible={ending}
      onClose={() => setEnding(false)}
      onEnd={async () => {
        await endTable(tableId)
        setEnding(false)
        router.replace('/cards')
      }}
    />
  )

  if (row.status === 'abandoned') {
    return (
      <Screen>
        {header}
        <Banner tone="info">{t('online.closed')}</Banner>
      </Screen>
    )
  }

  if (row.status === 'waiting' || !row.view) {
    return (
      <Screen>
        <View style={styles.header}>
          {header}
          {mySeat !== null ? endButton : null}
        </View>
        {notice}
        <Lobby row={row} me={me} mySeat={mySeat} nameOf={nameOf} onStart={() => act({ action: 'start' })} />
        {endSheet}
      </Screen>
    )
  }

  if (mySeat === null || !hand.data) {
    // Not one of the four: the scores only (hands are never shown to anyone else).
    return (
      <Screen>
        {header}
        <Text variant="title">{t('online.inProgress')}</Text>
        <Text variant="body" tone={color.inkMuted}>
          {t('online.score', { a: row.view.totals.A, b: row.view.totals.B })}
        </Text>
      </Screen>
    )
  }

  return (
    <>
      <CardTable
        view={row.view}
        myHand={hand.data.cards}
        mySeat={mySeat}
        seatName={(seat) => nameOf(row.seats.find((s) => s.seat === seat)?.userId ?? null)}
        onMove={(move) => act({ action: 'move', move })}
        onNextHand={() => void act({ action: 'next_hand' })}
        onGameOver={() => router.replace('/cards')}
        gameOverLabel={t('online.backToCards')}
        header={
          <View style={styles.headerStart}>
            {header}
            {endButton}
          </View>
        }
        notice={notice}
      />
      {endSheet}
    </>
  )
}

function Lobby({
  row,
  me,
  mySeat,
  nameOf,
  onStart,
}: {
  row: CardTableRow
  me: string
  mySeat: cards.Seat | null
  nameOf: (id: string) => string
  onStart: () => Promise<unknown>
}) {
  const { t } = useTranslation('cards')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [refused, setRefused] = useState<string | null>(null)
  const full = row.seats.length === 4
  const run = async (key: string, fn: () => Promise<unknown>): Promise<void> => {
    setBusy(key)
    setError(null)
    setRefused(null)
    try {
      const outcome = await fn()
      if (typeof outcome === 'string') setRefused(outcome)
    } catch (e) {
      setError(e)
    } finally {
      setBusy(null)
    }
  }
  const seatBox = (seat: cards.Seat) => {
    const who = row.seats.find((s) => s.seat === seat)
    const team = cards.teamOfSeat(seat)
    return (
      <Pressable
        key={seat}
        disabled={!!who || busy !== null}
        accessibilityRole="button"
        onPress={() => void run(`sit${seat}`, () => sitAt(row.id, seat))}
        style={({ pressed }) => [
          styles.seat,
          { borderColor: teamColor(team) },
          who?.userId === me && styles.mySeat,
          pressed && { backgroundColor: color.raised },
        ]}>
        <Text variant="caption" tone={teamColor(team)}>
          {t('online.seat', { team })}
        </Text>
        <Text variant="bodyStrong" numberOfLines={1} tone={who ? color.ink : color.accent}>
          {who ? nameOf(who.userId) : t(mySeat === null ? 'online.sitHere' : 'online.moveHere')}
        </Text>
      </Pressable>
    )
  }
  return (
    <Stack gap={space.lg}>
      <Stack gap={space.xs}>
        <Text variant="display" accessibilityRole="header">
          {t('online.lobbyTitle')}
        </Text>
        <Text variant="body" tone={color.inkMuted}>
          {t('online.lobbyBody')}
        </Text>
      </Stack>
      {/* Partners sit opposite: A in seats 0 and 2, B in 1 and 3; play goes 0 → 1 → 2 → 3. */}
      <View style={styles.grid}>
        <View style={styles.gridRow}>
          {seatBox(0)}
          {seatBox(1)}
        </View>
        <View style={styles.gridRow}>
          {seatBox(2)}
          {seatBox(3)}
        </View>
      </View>
      <ErrorText error={error} />
      {refused ? <Banner tone="danger">{t(`errors.${refused as 'failed'}`)}</Banner> : null}
      {mySeat !== null ? (
        <Stack gap={space.sm}>
          <Button
            label={full ? t('online.start') : t('online.waitingFor', { count: 4 - row.seats.length, n: 4 - row.seats.length })}
            size="lg"
            block
            disabled={!full}
            loading={busy === 'start'}
            onPress={() => void run('start', onStart)}
          />
          <Button
            label={t('online.leave')}
            variant="quiet"
            block
            loading={busy === 'leave'}
            onPress={() =>
              void run('leave', async () => {
                await leaveTable(row.id)
                router.replace('/cards')
              })
            }
          />
        </Stack>
      ) : null}
    </Stack>
  )
}

function EndTableSheet({ visible, onClose, onEnd }: { visible: boolean; onClose: () => void; onEnd: () => Promise<void> }) {
  const { t } = useTranslation('cards')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  return (
    <Sheet visible={visible} onClose={onClose} title={t('online.endTitle')} locked={busy}>
      <Stack gap={space.md}>
        <Text variant="body">{t('online.endBody')}</Text>
        <ErrorText error={error} />
        <Button
          label={t('online.end')}
          variant="danger"
          block
          loading={busy}
          onPress={() => {
            setBusy(true)
            setError(null)
            onEnd()
              .catch(setError)
              .finally(() => setBusy(false))
          }}
        />
      </Stack>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headerStart: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  grid: { gap: space.md },
  gridRow: { flexDirection: 'row', gap: space.md },
  seat: { flex: 1, padding: space.md, borderRadius: radius.md, borderWidth: 1, gap: space.xxs, minHeight: 72, justifyContent: 'center' },
  mySeat: { borderWidth: 2, backgroundColor: color.raised },
})
