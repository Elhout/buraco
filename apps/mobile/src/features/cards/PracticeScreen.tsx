import { cards } from '@buraco/shared'
import * as Haptics from 'expo-haptics'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable, StyleSheet, View } from 'react-native'
import { Banner, Button, Screen, Text } from '@/components/ui'
import { BackButton } from '@/features/auth/screens/BackButton'
import { formatNumber } from '@/lib/format'
import { color, radius, space, teamColor } from '@/theme/tokens'
import { HandResultSheet } from './HandResultSheet'
import { CardBack, PlayingCard } from './PlayingCard'
import {
  ME,
  PRACTICE_TARGET,
  type PracticeMatch,
  type Seat,
  type Staged,
  botStep,
  newMatch,
  nextHand,
  sortHand,
  stage,
  stagedCards,
  step,
} from './practice'
import { TableMelds } from './TableMelds'

/** How long a computer player "thinks" before each move, so you can follow the table. */
const BOT_DELAY_MS = 650

/**
 * /cards/practice: one hand after another against the computer until a team reaches 2,000.
 * You are seat 0 (team A); your partner sits opposite; the opponents left and right.
 * Nothing is saved or sent anywhere.
 */
export function PracticeScreen() {
  const { t } = useTranslation('cards')
  const [match, setMatch] = useState<PracticeMatch>(() => newMatch(Math.random))
  const [selected, setSelected] = useState<number[]>([])
  const [staged, setStaged] = useState<Staged>([])
  const [sortBy, setSortBy] = useState<'suit' | 'rank'>('suit')
  const [error, setError] = useState<cards.MoveError | null>(null)
  const { hand } = match
  const over = hand.phase === 'over'
  const botTurn = !over && hand.turn !== ME
  const myDraw = !over && hand.turn === ME && hand.phase === 'draw'
  const myPlay = !over && hand.turn === ME && hand.phase === 'play'

  // The computer players move one step at a time.
  useEffect(() => {
    if (!botTurn) return
    const timer = setTimeout(() => setMatch((m) => (m.hand.phase !== 'over' && m.hand.turn !== ME ? botStep(m) : m)), BOT_DELAY_MS)
    return () => clearTimeout(timer)
  }, [botTurn, match])

  const act = (move: cards.Move): void => {
    try {
      setMatch(step(match, ME, move))
      setSelected([])
      setStaged([])
      setError(null)
      void Haptics.selectionAsync()
    } catch (e) {
      if (!(e instanceof cards.CardMoveError)) throw e
      setError(e.code)
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
    }
  }

  const planned = stagedCards(staged)
  const myCards = sortHand(
    hand.hands[ME]!.filter((id) => !planned.has(id)),
    sortBy,
  )
  const toggle = (id: number): void => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))
  const plan = (target: 'new' | number): void => {
    setStaged(stage(staged, target, selected))
    setSelected([])
    setError(null)
  }

  const seatName = (seat: Seat): string => t(`seats.${SEAT_KEY[seat]}`)
  const status = over
    ? null
    : botTurn
      ? t('status.botTurn', { name: seatName(hand.turn) })
      : myDraw
        ? t('status.draw')
        : staged.length > 0
          ? t('status.confirm')
          : t('status.play')

  const top = hand.discard[hand.discard.length - 1]
  const footer = (
    <View style={styles.footer}>
      {error ? <Banner tone="danger">{t(`errors.${error}`)}</Banner> : null}
      <View style={styles.handHead}>
        <Text variant="label" tone={color.inkMuted}>
          {t('yourHand', { count: hand.hands[ME]!.length, n: formatNumber(hand.hands[ME]!.length) })}
        </Text>
        <Pressable accessibilityRole="button" onPress={() => setSortBy(sortBy === 'suit' ? 'rank' : 'suit')} hitSlop={8}>
          <Text variant="label" tone={color.accent}>
            {t(sortBy === 'suit' ? 'sortByRank' : 'sortBySuit')}
          </Text>
        </Pressable>
      </View>
      <View style={styles.hand}>
        {myCards.map((id) => (
          <View key={id} style={styles.handSlot}>
            <PlayingCard id={id} selected={selected.includes(id)} onPress={() => toggle(id)} />
          </View>
        ))}
      </View>
      <View style={styles.actions}>
        {myDraw ? (
          <>
            <Button label={t('actions.draw')} onPress={() => act({ type: 'draw' })} />
            <Button
              label={t('actions.take', { n: formatNumber(hand.discard.length) })}
              variant="secondary"
              disabled={hand.discard.length === 0}
              onPress={() => act({ type: 'take' })}
            />
          </>
        ) : null}
        {myPlay ? (
          <>
            <Button label={t('actions.meld')} variant="secondary" disabled={selected.length < 3} onPress={() => plan('new')} />
            {staged.length > 0 ? (
              <>
                <Button label={t('actions.layDown')} onPress={() => act({ type: 'play', plays: staged })} />
                <Button label={t('actions.clear')} variant="quiet" onPress={() => setStaged([])} />
              </>
            ) : (
              <Button
                label={t('actions.discard')}
                disabled={selected.length !== 1}
                onPress={() => selected[0] !== undefined && act({ type: 'discard', card: selected[0] })}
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
        <BackButton label={t('back')} fallback="/cards" />
        <Text variant="label" tone={color.inkMuted}>
          {t('handNo', { n: formatNumber(match.results.length + (over ? 0 : 1)) })}
        </Text>
      </View>
      <View style={styles.scores}>
        <TeamTotal team="A" label={t('table.us')} total={match.totals.A} />
        <Text variant="caption" tone={color.inkFaint}>
          {t('target', { n: formatNumber(PRACTICE_TARGET) })}
        </Text>
        <TeamTotal team="B" label={t('table.them')} total={match.totals.B} />
      </View>
      <View style={styles.seats}>
        {([1, 2, 3] as const).map((seat) => (
          <View key={seat} style={[styles.seat, hand.turn === seat && !over && styles.seatTurn]}>
            <Text variant="label" numberOfLines={1}>
              {seatName(seat)}
            </Text>
            <Text variant="caption" tone={color.inkMuted}>
              {t('cardsLeft', { count: hand.hands[seat]!.length, n: formatNumber(hand.hands[seat]!.length) })}
            </Text>
          </View>
        ))}
      </View>
      {status ? (
        <Text variant="bodyStrong" tone={botTurn ? color.inkMuted : color.accent} center>
          {status}
        </Text>
      ) : null}
      <View style={styles.center}>
        <View style={styles.pile}>
          <CardBack size="hand" count={hand.stock.length} />
          <Text variant="caption" tone={color.inkMuted}>
            {t('stock')}
          </Text>
        </View>
        <Pressable
          disabled={!myDraw || top === undefined}
          onPress={() => act({ type: 'take' })}
          style={styles.pile}
          accessibilityRole="button">
          {top !== undefined ? <PlayingCard id={top} /> : <View style={styles.emptyPile} />}
          <Text variant="caption" tone={color.inkMuted}>
            {t('discard', { n: formatNumber(hand.discard.length) })}
          </Text>
        </Pressable>
        <View style={styles.pile}>
          <View style={styles.mortos}>
            {hand.mortos.map((m, i) => (m ? <CardBack key={i} /> : <View key={i} style={styles.mortoGone} />))}
          </View>
          <Text variant="caption" tone={color.inkMuted}>
            {t('mortos')}
          </Text>
          <Text variant="caption" tone={color.inkFaint}>
            {t('mortoStatus', {
              us: t(hand.mortoTaken.A ? 'taken' : 'notTaken'),
              them: t(hand.mortoTaken.B ? 'taken' : 'notTaken'),
            })}
          </Text>
        </View>
      </View>
      <TableMelds hand={hand} team="B" />
      <TableMelds hand={hand} team="A" staged={staged} onAddTo={myPlay && selected.length > 0 ? (id) => plan(id) : undefined} />
      {over ? (
        <HandResultSheet
          match={match}
          onNext={() => setMatch(nextHand(match, Math.random))}
          onRestart={() => setMatch(newMatch(Math.random))}
        />
      ) : null}
    </Screen>
  )
}

const SEAT_KEY: Readonly<Record<Seat, 'you' | 'left' | 'partner' | 'right'>> = { 0: 'you', 1: 'left', 2: 'partner', 3: 'right' }

function TeamTotal({ team, label, total }: { team: 'A' | 'B'; label: string; total: number }) {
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
