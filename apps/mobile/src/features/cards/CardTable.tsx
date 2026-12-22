import { cards } from '@buraco/shared'
import * as Haptics from 'expo-haptics'
import { type ReactNode, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable, StyleSheet, View } from 'react-native'
import { Banner, Button, Screen, Text } from '@/components/ui'
import { formatNumber } from '@/lib/format'
import { color, radius, space, teamColor } from '@/theme/tokens'
import { HandResultSheet } from './HandResultSheet'
import { type MoveOutcome, type Seat, type Staged, relativeSeat, sortHand, stage, stagedCards } from './model'
import { CardBack, PlayingCard } from './PlayingCard'
import { TableMelds } from './TableMelds'

export interface CardTableProps {
  readonly view: cards.TableView
  readonly myHand: readonly number[]
  readonly mySeat: Seat
  readonly seatName: (seat: Seat) => string
  readonly onMove: (move: cards.Move) => MoveOutcome | Promise<MoveOutcome>
  /** Deals the next hand after the summary. */
  readonly onNextHand: () => void
  /** After the game is won: play again (practice) or leave (online). */
  readonly onGameOver: () => void
  readonly gameOverLabel: string
  /** The top bar (back button and anything else). */
  readonly header: ReactNode
  /** A notice above the table (connection, someone left). */
  readonly notice?: ReactNode
}

/**
 * The card table seen from your seat: scores, the other three players, stock, discard pile and
 * mortos, both teams' combinations, and your hand with the actions for your turn. Used by
 * practice mode (local game) and online tables (moves checked by the server).
 */
export function CardTable({
  view,
  myHand,
  mySeat,
  seatName,
  onMove,
  onNextHand,
  onGameOver,
  gameOverLabel,
  header,
  notice,
}: CardTableProps) {
  const { t } = useTranslation('cards')
  const [selected, setSelected] = useState<number[]>([])
  const [staged, setStaged] = useState<Staged>([])
  const [sortBy, setSortBy] = useState<'suit' | 'rank'>('suit')
  const [error, setError] = useState<Exclude<MoveOutcome, null> | null>(null)
  const [busy, setBusy] = useState(false)
  const [dismissed, setDismissed] = useState<number | null>(null)
  const myTeam = cards.teamOfSeat(mySeat)
  const theirTeam: cards.CardTeam = myTeam === 'A' ? 'B' : 'A'
  const over = view.phase === 'over'
  const myTurn = !over && view.turn === mySeat
  const myDraw = myTurn && view.phase === 'draw'
  const myPlay = myTurn && view.phase === 'play'

  const act = async (move: cards.Move): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const outcome = await onMove(move)
      if (outcome === null) {
        setSelected([])
        setStaged([])
        setError(null)
        void Haptics.selectionAsync()
      } else {
        setError(outcome)
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
      }
    } finally {
      setBusy(false)
    }
  }

  // Cards you planned are shown on the table, not in your hand; drop any you no longer hold.
  const inHand = new Set(myHand)
  const plan = staged.filter((p) => p.cards.every((id) => inHand.has(id)))
  const planned = stagedCards(plan)
  const shownHand = sortHand(
    myHand.filter((id) => !planned.has(id)),
    sortBy,
  )
  const toggle = (id: number): void => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))
  const addTo = (target: 'new' | number): void => {
    setStaged(stage(plan, target, selected))
    setSelected([])
    setError(null)
  }

  const status = over
    ? null
    : !myTurn
      ? t('status.othersTurn', { name: seatName(view.turn) })
      : myDraw
        ? t('status.draw')
        : plan.length > 0
          ? t('status.confirm')
          : t('status.play')
  const last = view.lastMove
  const lastText = last && !over ? lastMoveText(t, last, seatName(last.seat)) : null

  const top = view.discard[view.discard.length - 1]
  const footer = (
    <View style={styles.footer}>
      {error ? <Banner tone="danger">{t(`errors.${error}`)}</Banner> : null}
      <View style={styles.handHead}>
        <Text variant="label" tone={color.inkMuted}>
          {t('yourHand', { count: myHand.length, n: formatNumber(myHand.length) })}
        </Text>
        <Pressable accessibilityRole="button" onPress={() => setSortBy(sortBy === 'suit' ? 'rank' : 'suit')} hitSlop={8}>
          <Text variant="label" tone={color.accent}>
            {t(sortBy === 'suit' ? 'sortByRank' : 'sortBySuit')}
          </Text>
        </Pressable>
      </View>
      <View style={styles.hand}>
        {shownHand.map((id) => (
          <View key={id} style={styles.handSlot}>
            <PlayingCard id={id} selected={selected.includes(id)} onPress={() => toggle(id)} />
          </View>
        ))}
      </View>
      <View style={styles.actions}>
        {myDraw ? (
          <>
            <Button label={t('actions.draw')} loading={busy} onPress={() => void act({ type: 'draw' })} />
            <Button
              label={t('actions.take', { n: formatNumber(view.discard.length) })}
              variant="secondary"
              disabled={view.discard.length === 0 || busy}
              onPress={() => void act({ type: 'take' })}
            />
          </>
        ) : null}
        {myPlay ? (
          <>
            <Button label={t('actions.meld')} variant="secondary" disabled={selected.length < 3} onPress={() => addTo('new')} />
            {plan.length > 0 ? (
              <>
                <Button label={t('actions.layDown')} loading={busy} onPress={() => void act({ type: 'play', plays: plan })} />
                <Button label={t('actions.clear')} variant="quiet" onPress={() => setStaged([])} />
              </>
            ) : (
              <Button
                label={t('actions.discard')}
                loading={busy}
                disabled={selected.length !== 1}
                onPress={() => selected[0] !== undefined && void act({ type: 'discard', card: selected[0] })}
              />
            )}
          </>
        ) : null}
      </View>
    </View>
  )

  return (
    <Screen footer={footer}>
      <View style={styles.header}>
        {header}
        <Text variant="label" tone={color.inkMuted}>
          {t('handNo', { n: formatNumber(view.handNo) })}
        </Text>
      </View>
      {notice}
      <View style={styles.scores}>
        <TeamTotal team={myTeam} label={t('table.us', { team: myTeam })} total={view.totals[myTeam]} />
        <Text variant="caption" tone={color.inkFaint}>
          {t('target', { n: formatNumber(view.target) })}
        </Text>
        <TeamTotal team={theirTeam} label={t('table.them', { team: theirTeam })} total={view.totals[theirTeam]} />
      </View>
      <View style={styles.seats}>
        {([1, 2, 3] as const).map((offset) => {
          const seat = relativeSeat(mySeat, offset)
          return (
            <View key={seat} style={[styles.seat, view.turn === seat && !over && styles.seatTurn]}>
              <Text variant="caption" tone={color.inkFaint}>
                {t(`seats.${SEAT_KEY[offset]}`)}
              </Text>
              <Text variant="label" numberOfLines={1}>
                {seatName(seat)}
              </Text>
              <Text variant="caption" tone={color.inkMuted}>
                {t('cardsLeft', { count: view.handCounts[seat] ?? 0, n: formatNumber(view.handCounts[seat] ?? 0) })}
              </Text>
            </View>
          )
        })}
      </View>
      {status ? (
        <Text variant="bodyStrong" tone={myTurn ? color.accent : color.inkMuted} center>
          {status}
        </Text>
      ) : null}
      {lastText ? (
        <Text variant="caption" tone={color.inkMuted} center>
          {lastText}
        </Text>
      ) : null}
      <View style={styles.center}>
        <View style={styles.pile}>
          <CardBack size="hand" count={view.stockCount} />
          <Text variant="caption" tone={color.inkMuted}>
            {t('stock')}
          </Text>
        </View>
        <Pressable
          disabled={!myDraw || top === undefined || busy}
          onPress={() => void act({ type: 'take' })}
          style={styles.pile}
          accessibilityRole="button"
          accessibilityLabel={t('actions.take', { n: formatNumber(view.discard.length) })}>
          {top !== undefined ? <PlayingCard id={top} /> : <View style={styles.emptyPile} />}
          <Text variant="caption" tone={color.inkMuted}>
            {t('discard', { n: formatNumber(view.discard.length) })}
          </Text>
        </Pressable>
        <View style={styles.pile}>
          <View style={styles.mortos}>
            {view.mortos.map((here, i) => (here ? <CardBack key={i} /> : <View key={i} style={styles.mortoGone} />))}
          </View>
          <Text variant="caption" tone={color.inkMuted}>
            {t('mortos')}
          </Text>
          <Text variant="caption" tone={color.inkFaint}>
            {t('mortoStatus', {
              us: t(view.mortoTaken[myTeam] ? 'taken' : 'notTaken'),
              them: t(view.mortoTaken[theirTeam] ? 'taken' : 'notTaken'),
            })}
          </Text>
        </View>
      </View>
      <TableMelds melds={view.melds} team={theirTeam} label={t('table.them', { team: theirTeam })} />
      <TableMelds
        melds={view.melds}
        team={myTeam}
        label={t('table.us', { team: myTeam })}
        staged={plan}
        onAddTo={myPlay && selected.length > 0 ? (id) => addTo(id) : undefined}
      />
      {over && dismissed !== view.handNo ? (
        <HandResultSheet
          view={view}
          myTeam={myTeam}
          onNext={onNextHand}
          onGameOver={onGameOver}
          gameOverLabel={gameOverLabel}
          onClose={() => setDismissed(view.handNo)}
        />
      ) : null}
      {over && dismissed === view.handNo ? (
        <Button label={view.winner ? gameOverLabel : t('result.nextHand')} block onPress={view.winner ? onGameOver : onNextHand} />
      ) : null}
    </Screen>
  )
}

const SEAT_KEY = { 1: 'left', 2: 'partner', 3: 'right' } as const

type T = ReturnType<typeof useTranslation<'cards'>>['t']

function lastMoveText(t: T, last: cards.LastMove, name: string): string {
  switch (last.type) {
    case 'draw':
      return t('last.draw', { name })
    case 'take':
      return t('last.take', { name, count: last.count, n: formatNumber(last.count) })
    case 'play':
      return t('last.play', { name, count: last.count, n: formatNumber(last.count) })
    case 'discard':
      return t('last.discard', { name, card: cards.cardText(last.card) })
  }
}

function TeamTotal({ team, label, total }: { team: cards.CardTeam; label: string; total: number }) {
  return (
    <View style={styles.total}>
      <Text variant="label" tone={teamColor(team)}>
        {label}
      </Text>
      <Text variant="scoreSm" tone={teamColor(team)}>
        {formatNumber(total)}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  scores: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  total: { alignItems: 'center', minWidth: 80 },
  seats: { flexDirection: 'row', gap: space.sm },
  seat: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: space.xs,
    paddingHorizontal: space.xxs,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.line,
  },
  seatTurn: { borderColor: color.accent, backgroundColor: color.raised },
  center: { flexDirection: 'row', justifyContent: 'space-around', alignItems: 'flex-end' },
  pile: { alignItems: 'center', gap: space.xxs },
  emptyPile: { width: 54, height: 78, borderRadius: radius.sm, borderWidth: 1, borderStyle: 'dashed', borderColor: color.lineStrong },
  mortos: { flexDirection: 'row', gap: space.xs },
  mortoGone: { width: 30, height: 42, borderRadius: radius.sm, borderWidth: 1, borderStyle: 'dashed', borderColor: color.line },
  footer: { gap: space.sm },
  handHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  // Cards overlap and wrap into rows, so a big hand (after taking the pile) stays on screen.
  hand: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', paddingTop: space.md, paddingEnd: 20, rowGap: space.md },
  handSlot: { width: 34, overflow: 'visible' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, justifyContent: 'center' },
})
