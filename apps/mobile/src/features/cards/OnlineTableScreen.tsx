import { cards } from '@buraco/shared'
import { router, useLocalSearchParams } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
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
import { type CardTableRow, endTable, leaveTable, sitAt, useCardTable, useMyWatch, useTableActions, watchSeat } from './api'
import { CardTable } from './CardTable'
import { useReportScreenshots, useScreenshotNotices } from './screenshots'
import { useTableVoice } from './voice/useTableVoice'

/**
 * /cards/table/[id]: an online table. Waiting: pick a seat (seats 0 and 2 are team A, 1 and 3
 * team B); anyone seated starts once all four are in. Playing: the card table from your seat,
 * every move checked by the server. Members who are not playing pick one player to watch (only
 * that player's hand, never another at this table). Once it is over, anyone can replay it.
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
  const watch = useMyWatch(tableId, me)
  const down = useConnectionAlert(realtime)
  const [ending, setEnding] = useState(false)
  // At the table (the card table is on screen): as one of the four, or watching one of them.
  const seatedAs = table.data?.seats.find((s) => s.userId === me)?.seat ?? null
  const status = table.data?.status
  const role = seatedAs !== null ? 'player' : (watch.data ?? null) !== null ? 'watcher' : null
  const atTable =
    !!table.data?.view && !!hand.data && role !== null && (status === 'playing' || (status === 'finished' && role === 'player'))
  // Voice between the people at the table: microphones start muted; watchers only listen.
  const voice = useTableVoice({ tableId, me, role, seats: table.data?.seats ?? [], enabled: atTable })
  // A screenshot on any phone at the table is announced to everyone there.
  useReportScreenshots(tableId, atTable)
  const shot = useScreenshotNotices(tableId, atTable)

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

  const replayButton = row.view ? (
    <Button
      label={t('replay.open')}
      variant="secondary"
      block
      onPress={() => router.push({ pathname: '/cards/replay/[id]', params: { id: tableId } })}
    />
  ) : null

  if (row.status === 'abandoned') {
    return (
      <Screen>
        {header}
        <Banner tone="info">{t('online.closed')}</Banner>
        {replayButton}
      </Screen>
    )
  }

  if (row.status === 'finished' && row.view && (mySeat === null || !hand.data)) {
    return (
      <Screen>
        {header}
        <Text variant="title">{t('online.over', { team: row.view.winner ?? '' })}</Text>
        <Text variant="body" tone={color.inkMuted}>
          {t('online.score', { a: row.view.totals.A, b: row.view.totals.B })}
        </Text>
        {replayButton}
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

  const seatName = (seat: cards.Seat): string => nameOf(row.seats.find((s) => s.seat === seat)?.userId ?? null)
  const shotToast = shot ? (
    <View style={styles.toastWrap} pointerEvents="none">
      <View style={styles.toast} accessibilityRole="alert" testID="screenshot-toast">
        <Ionicons name="camera" size={15} color="#1E1A10" />
        <Text style={styles.toastText} numberOfLines={2}>
          {shot.userId === me ? t('screenshot.you') : t('screenshot.took', { name: nameOf(shot.userId) })}
        </Text>
      </View>
    </View>
  ) : null

  if (mySeat === null) {
    // Not one of the four: watch one player (their hand only), chosen once for this table.
    const watched = watch.data ?? null
    // Already watching someone: wait for their hand rather than offer the choice again.
    if (watched !== null && !hand.data) return <Screen>{header}</Screen>
    if (watched === null || !hand.data) {
      return (
        <Screen>
          {header}
          <WatchPicker
            row={row}
            seatName={seatName}
            loading={watch.isLoading || hand.isLoading}
            onPick={async (seat) => {
              await watchSeat(tableId, seat)
              await Promise.all([watch.refetch(), hand.refetch()])
            }}
          />
        </Screen>
      )
    }
    return (
      <>
        <CardTable
          view={row.view}
          myHand={hand.data.cards}
          mySeat={watched}
          seatName={seatName}
          onMove={() => 'not_your_turn'}
          deadline={row.view.deadline ?? null}
          onNextHand={() => undefined}
          onGameOver={() => router.replace('/cards')}
          gameOverLabel={t('online.backToCards')}
          onBack={() => router.replace('/cards')}
          notice={
            <>
              {notice}
              <Text style={styles.watching} numberOfLines={1}>
                {t('watch.watching', { name: seatName(watched) })}
                {voice ? ` · ${t('voice.listenOnly')}` : ''}
              </Text>
            </>
          }
          watching
          voice={voice}
        />
        {shotToast}
      </>
    )
  }

  if (!hand.data) return <Screen>{header}</Screen>

  return (
    <>
      <CardTable
        view={row.view}
        myHand={hand.data.cards}
        mySeat={mySeat}
        seatName={seatName}
        onMove={(move) => act({ action: 'move', move })}
        deadline={row.view.deadline ?? null}
        onTimeout={() => void act({ action: 'timeout' })}
        onNextHand={() => void act({ action: 'next_hand' })}
        onGameOver={() => router.replace('/cards')}
        gameOverLabel={t('online.backToCards')}
        onBack={() => router.replace('/cards')}
        onEnd={() => setEnding(true)}
        notice={
          voice?.micError ? (
            <>
              {notice}
              <Text style={styles.watching} numberOfLines={2}>
                {t('voice.micBlocked')}
              </Text>
            </>
          ) : (
            notice
          )
        }
        voice={voice}
      />
      {shotToast}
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

/** Pick the one player to watch; the choice is final for this table. */
function WatchPicker({
  row,
  seatName,
  loading,
  onPick,
}: {
  row: CardTableRow
  seatName: (seat: cards.Seat) => string
  loading: boolean
  onPick: (seat: cards.Seat) => Promise<void>
}) {
  const { t } = useTranslation('cards')
  const [chosen, setChosen] = useState<cards.Seat | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const totals = row.view?.totals ?? { A: 0, B: 0 }
  return (
    <Stack gap={space.lg}>
      <Stack gap={space.xs}>
        <Text variant="display" accessibilityRole="header">
          {t('watch.title')}
        </Text>
        <Text variant="body" tone={color.inkMuted}>
          {t('online.score', { a: totals.A, b: totals.B })}
        </Text>
        <Text variant="body" tone={color.inkMuted}>
          {t('watch.body')}
        </Text>
      </Stack>
      <View style={styles.grid}>
        {([0, 1, 2, 3] as const).map((seat) => {
          const team = cards.teamOfSeat(seat)
          return (
            <Pressable
              key={seat}
              disabled={loading || busy}
              accessibilityRole="button"
              accessibilityState={{ selected: chosen === seat }}
              onPress={() => setChosen(seat)}
              style={({ pressed }) => [
                styles.seat,
                { borderColor: teamColor(team) },
                chosen === seat && styles.mySeat,
                pressed && { backgroundColor: color.raised },
              ]}>
              <Text variant="caption" tone={teamColor(team)}>
                {t('online.seat', { team })}
              </Text>
              <Text variant="bodyStrong" numberOfLines={1}>
                {seatName(seat)}
              </Text>
            </Pressable>
          )
        })}
      </View>
      {chosen !== null ? <Banner tone="warning">{t('watch.final', { name: seatName(chosen) })}</Banner> : null}
      <ErrorText error={error} />
      <Button
        label={chosen === null ? t('watch.pick') : t('watch.confirm', { name: seatName(chosen) })}
        size="lg"
        block
        disabled={chosen === null}
        loading={busy}
        onPress={() => {
          if (chosen === null) return
          setBusy(true)
          setError(null)
          onPick(chosen)
            .catch(setError)
            .finally(() => setBusy(false))
        }}
      />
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
  grid: { gap: space.md },
  gridRow: { flexDirection: 'row', gap: space.md },
  seat: { flex: 1, padding: space.md, borderRadius: radius.md, borderWidth: 1, gap: space.xxs, minHeight: 72, justifyContent: 'center' },
  mySeat: { borderWidth: 2, backgroundColor: color.raised },
  watching: { color: '#F2C94C', fontSize: 12, textAlign: 'center', paddingVertical: 2 },
  // The screenshot notice floats over the top of the table and never takes a touch.
  toastWrap: { position: 'absolute', top: 44, start: 0, end: 0, alignItems: 'center' },
  toast: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    maxWidth: '80%',
    backgroundColor: '#F2C94C',
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  toastText: { color: '#1E1A10', fontSize: 13, fontWeight: '600', flexShrink: 1 },
})
