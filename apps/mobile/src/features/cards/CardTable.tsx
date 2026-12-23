import { Ionicons } from '@expo/vector-icons'
import { cards } from '@buraco/shared'
import * as Haptics from 'expo-haptics'
import { type ReactNode, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import Animated, { FadeIn, LinearTransition } from 'react-native-reanimated'
import { I18nManager, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { formatNumber } from '@/lib/format'
import { holdPage } from '@/lib/holdPage'
import { canLockOrientation, lockLandscape, lockPortrait } from '@/lib/orientation'
import { font } from '@/theme/tokens'
import { HAND_PAD_TOP, HAND_ROW_H, HandFan } from './HandFan'
import { HandResultSheet } from './HandResultSheet'
import { TurnTimer } from './TurnTimer'
import {
  type MoveOutcome,
  type Seat,
  type Staged,
  type StageTarget,
  relativeSeat,
  sortHand,
  stage,
  stagedCards,
  stagedPlayValid,
  type HandSort,
  customOrder,
  fanSlot,
  moveCards,
  pileJitter,
  pileSpread,
  arrivedCards,
  SUIT_SYMBOL,
  rankLabel,
  stageProblem,
} from './model'
import { CARD_SIZE, CardBack, FELT, PlayingCard } from './PlayingCard'
import { ON_FELT, ON_FELT_MUTED, TableMelds, type ZoneView } from './TableMelds'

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
  readonly onBack: () => void
  /** Ends the table for everyone (online only). */
  readonly onEnd?: () => void
  /** A notice above the table (connection, someone left). */
  readonly notice?: ReactNode
  /** When the current turn's time runs out (tables with a turn timer). */
  readonly deadline?: string | null
  /** Time ran out: have the computer play that turn. */
  readonly onTimeout?: () => void
  /**
   * Someone not playing watches the table from this seat: they see that one player's hand, and
   * cannot move, deal or end the table.
   */
  readonly watching?: boolean
}

type Rect = { x: number; y: number; w: number; h: number }

const noop = (): void => undefined

/**
 * The card table seen from your seat: your partner opposite, opponents left and right, the stock,
 * discard pile in the middle, each team's combinations on its side, and your hand
 * fanned at the bottom. Tap a card to select, double-tap to discard, or drag it onto the table.
 * Used by practice mode (local game) and online tables (moves checked by the server).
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
  onBack,
  onEnd,
  notice,
  deadline,
  onTimeout,
  watching = false,
}: CardTableProps) {
  const { t } = useTranslation('cards')
  const [selected, setSelected] = useState<number[]>([])
  const [staged, setStaged] = useState<Staged>([])
  const [sortBy, setSortBy] = useState<HandSort>('suit')
  const [myOrder, setMyOrder] = useState<number[]>([])
  const [error, setError] = useState<Exclude<MoveOutcome, null> | null>(null)
  const [busy, setBusy] = useState(false)
  const [pileWidth, setPileWidth] = useState(0)
  // Turned sideways: the table on one side, your hand and buttons on the other.
  const window = useWindowDimensions()
  const landscape = window.width > window.height
  // Card tables are played sideways: turn the screen where the app can, otherwise ask.
  useEffect(() => {
    lockLandscape()
    return lockPortrait
  }, [])
  // On the web, the page itself must not slide around while you move cards.
  useEffect(() => holdPage(), [])
  const askToTurn = !landscape && (Platform.OS === 'web' || canLockOrientation)
  const [dismissed, setDismissed] = useState<number | null>(null)
  // Drop targets and where they were on screen when the drag started (mutable, never rendered).
  const [targets] = useState(() => ({ zones: new Map<string, ZoneView>(), rects: new Map<string, Rect>() }))
  const myTeam = cards.teamOfSeat(mySeat)
  const theirTeam: cards.CardTeam = myTeam === 'A' ? 'B' : 'A'
  const over = view.phase === 'over'
  const myTurn = !watching && !over && view.turn === mySeat
  const myDraw = myTurn && view.phase === 'draw'
  const myPlay = myTurn && view.phase === 'play'
  // The cards you just drew or took stay marked for the rest of your turn.
  const [seen, setSeen] = useState(() => ({ key: myHand.join(','), hand: myHand, handNo: view.handNo, fresh: [] as number[] }))
  const handKey = myHand.join(',')
  if (seen.handNo !== view.handNo) {
    // A new deal: nothing in it is "just drawn".
    setSeen({ key: handKey, hand: myHand, handNo: view.handNo, fresh: [] })
  } else if (seen.key !== handKey) {
    const arrived = arrivedCards(seen.hand, myHand)
    const held = new Set(myHand)
    setSeen({ ...seen, key: handKey, hand: myHand, fresh: arrived.length > 0 ? arrived : seen.fresh.filter((id) => held.has(id)) })
  }
  // Once your turn is over, the mark goes (it never carries into your next turn).
  if (!myTurn && seen.fresh.length > 0) setSeen({ ...seen, fresh: [] })
  const fresh = myTurn ? seen.fresh : []

  /** Sends a move; once it is played, the plan becomes `after` (combinations still unfinished). */
  const act = async (move: cards.Move, after: Staged = [], onRefused?: Staged): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const outcome = await onMove(move)
      if (outcome === null) {
        setSelected([])
        setStaged(after)
        setError(null)
        void Haptics.selectionAsync()
      } else {
        // Refused: put the cards back the way they were, so nothing looks played that was not.
        if (onRefused) setStaged(onRefused)
        setError(outcome)
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
      }
    } finally {
      setBusy(false)
    }
  }

  // Planned cards show on the table, not in your hand; drop any you no longer hold.
  const inHand = new Set(myHand)
  // Chosen cards you no longer hold (played, thrown by the timer, a new deal) stop being chosen.
  if (selected.some((id) => !inHand.has(id))) setSelected(selected.filter((id) => inHand.has(id)))
  // Unfinished plans end with your turn (the timer may have played it for you).
  if (!myTurn && staged.length > 0) setStaged([])
  // A new game starts its hand numbers again: show every result panel.
  if (!over && dismissed !== null) setDismissed(null)
  const plan = staged.filter((p) => p.cards.every((id) => inHand.has(id)))
  const planned = stagedCards(plan)
  const loose = myHand.filter((id) => !planned.has(id))
  const ordered = sortBy === 'custom' ? customOrder(myOrder, loose) : sortHand(loose, sortBy)
  // What you just drew or took sits at the end of your hand until your turn is over, so you can
  // find it; then it slides into its sorted place.
  const isFresh = new Set(fresh)
  const shownHand = [...ordered.filter((id) => !isFresh.has(id)), ...ordered.filter((id) => isFresh.has(id))]
  // Dragging a card within your hand puts it where you let go (and switches to your own order).
  const rearrange = (ids: readonly number[], x: number, y: number, r: { x: number; y: number; w: number }): void => {
    const to = fanSlot(shownHand.length, r.w, CARD_SIZE.hand.w, HAND_ROW_H, HAND_PAD_TOP, x - r.x, y - r.y)
    setMyOrder(moveCards(shownHand, ids, to))
    setSortBy('custom')
    // You placed it yourself: it no longer needs to wait at the end.
    setSeen((v) => ({ ...v, fresh: [] }))
    void Haptics.selectionAsync()
  }
  const plan_ = (target: StageTarget, ids: readonly number[]): void => {
    if (!myPlay) {
      setError(myTurn ? 'draw_first' : 'not_your_turn')
      return
    }
    // A move is still on its way: leave the cards where they are (try again in a moment).
    if (busy) return
    const next = stage(plan, target, ids)
    setSelected([])
    // A card that can't go there is refused at once and goes back to your hand, with the reason.
    const problem = stageProblem(view.melds, next, target)
    if (problem) {
      setError(problem)
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)
      return
    }
    setError(null)
    setStaged(next)
    // Every valid combination goes down at once (no extra button); unfinished ones wait for more cards.
    const ready = next.filter((p) => stagedPlayValid(view.melds, p))
    // A play may never leave just one card: wait for the last card too (going out over several
    // combinations, e.g. a 2 on each of two), then lay everything down together.
    const leftAfter = myHand.length - ready.reduce((n, p) => n + p.cards.length, 0)
    if (ready.length > 0 && leftAfter === 1) {
      setStaged(next)
      setError('last_card')
      void Haptics.selectionAsync()
      return
    }
    if (ready.length > 0) {
      void act(
        { type: 'play', plays: ready },
        next.filter((p) => !ready.includes(p)),
        plan,
      )
    } else void Haptics.selectionAsync()
  }
  const toggle = (id: number): void => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))
  const discard = (id: number): void => {
    // A throw (double tap or drag) never leaves the card chosen, even when it is refused: the
    // double tap's first tap chose it, and it would slip into the next combination unnoticed.
    setSelected((sel) => sel.filter((x) => x !== id))
    if (!myPlay) {
      setError(myTurn ? 'draw_first' : 'not_your_turn')
      return
    }
    void act({ type: 'discard', card: id })
  }

  // Drop targets: measured when a drag starts, so a scrolled or resized table is still right.
  const zoneRef =
    (key: string) =>
    (v: ZoneView | null): void => {
      if (v) targets.zones.set(key, v)
      else targets.zones.delete(key)
    }
  const measure = (): void => {
    targets.rects.clear()
    for (const [key, v] of targets.zones) v.measureInWindow((x, y, w, h) => targets.rects.set(key, { x, y, w, h }))
  }
  const drop = (id: number, x: number, y: number): void => {
    // The smallest target under the finger wins (a combination before the whole side).
    let hit: string | null = null
    let area = Infinity
    for (const [key, r] of targets.rects) {
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h && r.w * r.h < area) {
        hit = key
        area = r.w * r.h
      }
    }
    if (!hit) return
    const group = selected.includes(id) ? selected : [id]
    if (hit === 'hand') {
      const r = targets.rects.get('hand')
      if (r) rearrange(group, x, y, r)
      return
    }
    if (hit === 'discard') {
      if (group.length > 1) setError('one_card')
      else discard(id)
    } else if (hit === 'side') plan_('new', group)
    else if (hit.startsWith('meld:')) plan_(Number(hit.slice(5)), group)
    else if (hit.startsWith('planned:')) plan_({ planned: Number(hit.slice(8)) }, group)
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
  const lastText =
    fresh.length > 0
      ? t('table.youGot', { cards: fresh.map((id) => cardLabel(id)).join('  ') })
      : last && !over
        ? lastMoveText(t, last, seatName(last.seat))
        : null
  // Sideways the pile strip is wide but short: slightly smaller cards, all of them visible.
  const pileDims = landscape ? { w: 50, h: 70 } : CARD_SIZE.pile
  const spread = pileSpread(view.discard.length, pileWidth, pileDims.w)
  const pile = spread.shown > 0 ? view.discard.slice(-spread.shown) : []
  const sideLabel = (key: 'table.us' | 'table.them', team: cards.CardTeam): string =>
    view.mortoTaken[team] ? `${t(key, { team })} · ${t('mortoTakenTag')}` : t(key, { team })

  const seat = (offset: 1 | 2 | 3, narrow = false) => {
    const s = relativeSeat(mySeat, offset)
    return (
      <SeatBadge
        name={seatName(s)}
        count={view.handCounts[s] ?? 0}
        active={!over && view.turn === s}
        team={cards.teamOfSeat(s)}
        narrow={narrow}
      />
    )
  }

  const stockEl = (
    <Pressable
      disabled={!myDraw || busy}
      onPress={() => void act({ type: 'draw' })}
      style={[styles.pile, myDraw && styles.glow]}
      accessibilityRole="button"
      accessibilityLabel={t('actions.draw')}
      testID="stock">
      <CardBack w={pileDims.w} h={pileDims.h} count={view.stockCount} />
      <Text style={styles.pileLabel}>{t('stock')}</Text>
    </Pressable>
  )
  // The two mortos, crosswise beside the stock: each one shows until a team takes it.
  const mortosEl = (
    <View style={styles.mortos} accessibilityLabel={t('mortosLeft', { count: view.mortos.filter(Boolean).length })}>
      {view.mortos.map((left, i) => (
        <View key={i} style={[styles.morto, !left && styles.mortoGone]}>
          {left ? <CardBack w={Math.round(pileDims.h * 0.5)} h={Math.round(pileDims.w * 0.5)} /> : <View style={styles.mortoEmpty} />}
        </View>
      ))}
      <Text style={styles.pileLabel}>{t('mortoLabel')}</Text>
    </View>
  )
  const discardEl = (
    <Pressable
      ref={zoneRef('discard')}
      collapsable={false}
      disabled={!myDraw || pile.length === 0 || busy}
      onPress={() => void act({ type: 'take' })}
      style={[styles.pile, styles.discard, landscape && styles.discardWide, myDraw && pile.length > 0 && styles.glow]}
      accessibilityRole="button"
      accessibilityLabel={t('actions.take', { n: formatNumber(view.discard.length) })}
      testID="pile">
      {/* The whole pile, spread so you can see what is in it (newest on top, at the end). */}
      <View style={[styles.pileSpread, { height: pileDims.h + 6 }]} onLayout={(e) => setPileWidth(e.nativeEvent.layout.width)}>
        {pile.length === 0 ? <View style={[styles.emptyPile, { width: pileDims.w, height: pileDims.h }]} /> : null}
        {pile.map((id, i) => {
          const j = pileJitter(id)
          const left = (pileWidth - (pileDims.w + spread.step * (pile.length - 1))) / 2 + i * spread.step
          return (
            <Animated.View
              key={id}
              entering={FadeIn.duration(160)}
              layout={LinearTransition.duration(160)}
              style={{ position: 'absolute', left, top: 3 + j.dy, transform: [{ rotate: `${j.rotate}deg` }] }}>
              <PlayingCard id={id} dims={pileDims} />
            </Animated.View>
          )
        })}
      </View>
      <Text style={styles.pileLabel}>{t('discard', { n: formatNumber(view.discard.length) })}</Text>
    </Pressable>
  )
  const piles = (
    <View style={styles.piles}>
      {stockEl}
      {mortosEl}
      {discardEl}
    </View>
  )
  // Each side's share of the table grows with its cards on it, so the busier side gets more room.
  const weight = (team: cards.CardTeam): number =>
    30 + view.melds.filter((m) => m.team === team).reduce((n, m) => n + m.cards.length + 3, 0)
  const usWeight = weight(myTeam) + plan.reduce((n, p) => n + p.cards.length, 0)
  const themMelds = <TableMelds melds={view.melds} team={theirTeam} label={sideLabel('table.them', theirTeam)} weight={weight(theirTeam)} />
  const usMelds = (
    <TableMelds
      melds={view.melds}
      team={myTeam}
      weight={usWeight}
      label={sideLabel('table.us', myTeam)}
      onNew={myPlay && selected.length > 0 ? () => plan_('new', selected) : undefined}
      staged={plan}
      zoneRef={zoneRef}
      onAddTo={myPlay && selected.length > 0 ? (target) => plan_(target, selected) : undefined}
    />
  )

  const statusEl = (
    <View style={styles.statusArea}>
      {error ? (
        <Pressable onPress={() => setError(null)} style={styles.error} accessibilityRole="alert">
          <Text style={styles.errorText}>{t(`errors.${error}`)}</Text>
        </Pressable>
      ) : status ? (
        <Text style={[styles.status, myTurn && styles.statusMine]} numberOfLines={1}>
          {status}
        </Text>
      ) : null}
      {lastText && !error ? (
        <Text style={styles.last} numberOfLines={1}>
          {lastText}
        </Text>
      ) : null}
    </View>
  )
  const sortEl = (
    <View style={styles.sorts}>
      {(['suit', 'rank', 'custom'] as const).map((k) => (
        <Pressable
          key={k}
          accessibilityRole="button"
          accessibilityState={{ selected: sortBy === k }}
          onPress={() => {
            if (k === 'custom' && sortBy !== 'custom') setMyOrder(shownHand)
            setSortBy(k)
          }}
          hitSlop={6}
          style={[styles.sortChip, sortBy === k && styles.sortChipOn]}>
          <Text style={[styles.sort, sortBy === k && styles.sortOn]}>{t(`sort.${k}`)}</Text>
        </Pressable>
      ))}
    </View>
  )
  const handEl = (
    <HandFan
      cards={shownHand}
      selected={selected}
      fresh={fresh}
      onTap={watching ? noop : toggle}
      onDoubleTap={watching ? noop : discard}
      onDrop={(id, x, y) => {
        if (!watching) drop(id, x, y)
        else {
          const r = targets.rects.get('hand')
          if (r && x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) rearrange([id], x, y, r)
        }
      }}
      onDragStart={measure}
      fanRef={zoneRef('hand')}
      flat={landscape}
    />
  )
  const actionsEl = (
    <View style={styles.actions}>
      {myDraw ? (
        <>
          <TableButton label={t('actions.draw')} tone="gold" disabled={busy} onPress={() => void act({ type: 'draw' })} />
          <TableButton
            label={t('actions.take', { n: formatNumber(view.discard.length) })}
            disabled={view.discard.length === 0 || busy}
            onPress={() => void act({ type: 'take' })}
          />
        </>
      ) : null}
      {myPlay ? (
        <>
          {plan.length > 0 ? (
            <TableButton label={t('actions.clear')} onPress={() => setStaged([])} />
          ) : (
            <TableButton
              label={t('actions.discard')}
              tone="gold"
              disabled={selected.length !== 1 || busy}
              onPress={() => selected[0] !== undefined && discard(selected[0])}
            />
          )}
        </>
      ) : null}
      {over && dismissed === view.handNo && (view.winner || !watching) ? (
        <TableButton
          label={view.winner ? gameOverLabel : t('result.nextHand')}
          tone="gold"
          onPress={view.winner ? onGameOver : onNextHand}
        />
      ) : null}
    </View>
  )

  if (askToTurn) {
    return (
      <View style={[styles.root, styles.turn]}>
        <Ionicons name="phone-landscape-outline" size={64} color="#F2C94C" />
        <Text style={styles.turnTitle}>{t('turnPhone.title')}</Text>
        <Text style={styles.turnBody}>{t('turnPhone.body')}</Text>
        <TableButton label={t('back')} onPress={onBack} />
      </View>
    )
  }

  const sheetEl =
    over && dismissed !== view.handNo ? (
      <HandResultSheet
        view={view}
        myTeam={myTeam}
        onNext={onNextHand}
        canDeal={!watching}
        onGameOver={onGameOver}
        gameOverLabel={gameOverLabel}
        onClose={() => setDismissed(view.handNo)}
      />
    ) : null

  if (landscape) {
    // Sideways, laid out like a card table: the side players at the edges with their cards, your
    // partner across the top, both teams' combinations filling the middle as columns, the stock
    // and the open pile in a lane, and your hand in a tray along the bottom edge.
    const sideSeat = (offset: 1 | 3) => {
      const s = relativeSeat(mySeat, offset)
      return <TopSeat name={seatName(s)} count={view.handCounts[s] ?? 0} active={!over && view.turn === s} team={cards.teamOfSeat(s)} />
    }
    const partner = relativeSeat(mySeat, 2)
    const scoreBox = (team: cards.CardTeam) => (
      <View style={[styles.scoreBox, team === myTeam && styles.scoreBoxUs]}>
        <Text style={[styles.scoreBoxTeam, team === myTeam && styles.us]}>{t(team === myTeam ? 'table.us' : 'table.them', { team })}</Text>
        <Text style={styles.scoreBoxPoints}>{formatNumber(view.totals[team])}</Text>
        {view.mortoTaken[team] ? (
          <View accessibilityLabel={t('mortoTakenTag')}>
            <CardBack w={10} h={14} />
          </View>
        ) : null}
      </View>
    )
    const message = error ? (
      <Pressable onPress={() => setError(null)} accessibilityRole="alert">
        <Text style={[styles.laneText, styles.laneError]} numberOfLines={4}>
          {t(`errors.${error}`)}
        </Text>
      </Pressable>
    ) : (
      <Text style={[styles.laneText, myTurn && styles.statusMine]} numberOfLines={2}>
        {status}
        {lastText ? `\n${lastText}` : ''}
      </Text>
    )
    return (
      <View style={styles.root}>
        <SafeAreaView style={styles.safeWide} edges={['left', 'right']}>
          <View style={styles.wideTop}>
            <Pressable onPress={onBack} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('back')} style={styles.iconButton}>
              <Ionicons name={I18nManager.isRTL ? 'arrow-forward' : 'arrow-back'} size={20} color={ON_FELT} />
            </Pressable>
            {/* All three other players sit along the top, so the table below gets the whole width. */}
            <View style={styles.wideTopMiddle}>
              {sideSeat(1)}
              <TopSeat
                name={seatName(partner)}
                count={view.handCounts[partner] ?? 0}
                active={!over && view.turn === partner}
                team={cards.teamOfSeat(partner)}
              />
              {sideSeat(3)}
            </View>
            <Text style={styles.handNo}>{t('handNo', { n: formatNumber(view.handNo) })}</Text>
            {scoreBox(myTeam)}
            {scoreBox(theirTeam)}
            {onEnd ? (
              <Pressable
                onPress={onEnd}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel={t('online.end')}
                style={styles.iconButton}>
                <Ionicons name="flag-outline" size={18} color={ON_FELT} />
              </Pressable>
            ) : null}
          </View>
          {notice}
          <View style={styles.wideMiddle}>
            <View style={styles.wideMelds}>
              {/* Each side's width follows its cards on the table, so a crowded side gets the room. */}
              <View style={[styles.halfPanel, { flex: usWeight }]}>{usMelds}</View>
              <View style={[styles.halfPanel, { flex: weight(theirTeam) }]}>{themMelds}</View>
            </View>
            {/* The stock, the mortos and the pile in a narrow column at the side: the combinations get the height. */}
            <View style={styles.laneCol}>
              <View style={styles.laneTop}>
                {stockEl}
                {mortosEl}
              </View>
              {discardEl}
              <View style={styles.laneInfo}>
                {message}
                {plan.length > 0 ? <TableButton small label={t('actions.clear')} onPress={() => setStaged([])} /> : null}
                {over && dismissed === view.handNo && (view.winner || !watching) ? (
                  <TableButton
                    small
                    label={view.winner ? gameOverLabel : t('result.nextHand')}
                    tone="gold"
                    onPress={view.winner ? onGameOver : onNextHand}
                  />
                ) : null}
              </View>
            </View>
          </View>
          {/* Your hand in a tray along the bottom edge; the cards run off it, their corners show. */}
          <View style={styles.tray}>
            <View style={styles.trayMe}>
              <View style={[styles.avatar, myTurn && styles.avatarActive, { borderColor: myTeam === 'A' ? '#E58A5B' : '#7FA8D9' }]}>
                <Text style={styles.avatarText}>{seatName(mySeat).slice(0, 1).toUpperCase()}</Text>
              </View>
              {deadline && !over ? <TurnTimer deadline={deadline} onTimeout={onTimeout} /> : null}
            </View>
            <View style={styles.trayHand}>{handEl}</View>
            <View style={styles.traySorts}>
              {(['suit', 'rank', 'custom'] as const).map((k) => (
                <Pressable
                  key={k}
                  accessibilityRole="button"
                  accessibilityLabel={t(`sort.${k}`)}
                  accessibilityState={{ selected: sortBy === k }}
                  onPress={() => {
                    if (k === 'custom' && sortBy !== 'custom') setMyOrder(shownHand)
                    setSortBy(k)
                  }}
                  hitSlop={4}
                  style={[styles.sortSquare, sortBy === k && styles.sortChipOn]}>
                  {k === 'custom' ? (
                    <Ionicons name="hand-left-outline" size={13} color={sortBy === k ? '#123A29' : '#F2C94C'} />
                  ) : (
                    <Text style={[styles.sortGlyph, sortBy === k && styles.sortOn]}>{k === 'suit' ? '♠♥' : '77'}</Text>
                  )}
                </Pressable>
              ))}
            </View>
          </View>
        </SafeAreaView>
        {sheetEl}
      </View>
    )
  }

  return (
    <View style={styles.root}>
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <View style={styles.topBar}>
          <Pressable onPress={onBack} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('back')} style={styles.iconButton}>
            <Ionicons name={I18nManager.isRTL ? 'arrow-forward' : 'arrow-back'} size={22} color={ON_FELT} />
          </Pressable>
          <View style={styles.scorePill}>
            <Text style={[styles.score, styles.us]}>
              {t('table.us', { team: myTeam })} {formatNumber(view.totals[myTeam])}
            </Text>
            <Text style={styles.scoreSep}>·</Text>
            <Text style={styles.score}>
              {t('table.them', { team: theirTeam })} {formatNumber(view.totals[theirTeam])}
            </Text>
          </View>
          {deadline && !over ? (
            <TurnTimer deadline={deadline} onTimeout={onTimeout} />
          ) : (
            <Text style={styles.handNo}>{t('handNo', { n: formatNumber(view.handNo) })}</Text>
          )}
          {onEnd ? (
            <Pressable
              onPress={onEnd}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={t('online.end')}
              style={styles.iconButton}>
              <Ionicons name="flag-outline" size={20} color={ON_FELT} />
            </Pressable>
          ) : null}
        </View>
        {notice}
        <View style={styles.body}>
          <View style={styles.table}>
            {/* The other three players in one slim row, so the combinations get the table. */}
            <View style={styles.seatStrip}>
              {seat(1)}
              {seat(2)}
              {seat(3)}
            </View>
            {themMelds}
            <View style={styles.middle}>{piles}</View>
            {usMelds}
          </View>
          {statusEl}
          <View style={styles.handHead}>
            <Text style={styles.handLabel}>{t('yourHand', { count: myHand.length, n: formatNumber(myHand.length) })}</Text>
            {sortEl}
          </View>
          {handEl}
          {actionsEl}
        </View>
      </SafeAreaView>
      {sheetEl}
    </View>
  )
}

/** A player at the table: initial, name and how many cards they hold; framed while it is their turn. */
function SeatBadge({
  name,
  count,
  active,
  team,
  narrow,
}: {
  name: string
  count: number
  active: boolean
  team: cards.CardTeam
  /** Stacked (avatar over name over cards), for the edges of a sideways table. */
  narrow: boolean
}) {
  return (
    <View style={[styles.seat, narrow && styles.seatNarrow, active && styles.seatActive]}>
      <View style={[styles.avatar, { borderColor: team === 'A' ? '#E58A5B' : '#7FA8D9' }]}>
        <Text style={styles.avatarText}>{name.slice(0, 1).toUpperCase()}</Text>
      </View>
      <Text style={[styles.seatName, narrow && styles.seatNameNarrow]} numberOfLines={1}>
        {name}
      </Text>
      <View style={styles.seatCards}>
        <CardBack w={16} h={22} />
        <Text style={styles.seatCount}>{count}</Text>
      </View>
    </View>
  )
}

/** Your partner across the top of the sideways table: avatar, name and how many cards they hold. */
function TopSeat({ name, count, active, team }: { name: string; count: number; active: boolean; team: cards.CardTeam }) {
  return (
    <View style={styles.topSeat}>
      <View style={[styles.avatar, active && styles.avatarActive, { borderColor: team === 'A' ? '#E58A5B' : '#7FA8D9' }]}>
        <Text style={styles.avatarText}>{name.slice(0, 1).toUpperCase()}</Text>
      </View>
      <Text style={styles.sideName} numberOfLines={1}>
        {name}
      </Text>
      <View>
        <CardBack w={20} h={28} />
        <View style={styles.countBubble}>
          <Text style={styles.countBubbleText}>{count}</Text>
        </View>
      </View>
    </View>
  )
}

function TableButton({
  label,
  onPress,
  disabled,
  tone = 'light',
  small = false,
}: {
  label: string
  onPress: () => void
  disabled?: boolean
  tone?: 'gold' | 'light'
  small?: boolean
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        small && styles.buttonSmall,
        tone === 'gold' ? styles.buttonGold : styles.buttonLight,
        disabled && styles.buttonOff,
        pressed && { opacity: 0.8 },
      ]}>
      <Text style={[styles.buttonText, small && styles.buttonTextSmall, tone === 'gold' && { color: '#1E1A10' }]}>{label}</Text>
    </Pressable>
  )
}

type T = ReturnType<typeof useTranslation<'cards'>>['t']

export function lastMoveText(t: T, last: cards.LastMove, name: string): string {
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

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#123A29' },
  turn: { alignItems: 'center', justifyContent: 'center', gap: 14, padding: 32 },
  turnTitle: { color: ON_FELT, fontFamily: font.semibold, fontSize: 20, textAlign: 'center' },
  turnBody: { color: ON_FELT_MUTED, fontFamily: font.regular, fontSize: 14, textAlign: 'center' },
  safe: { flex: 1, paddingHorizontal: 8 },
  topBar: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 44 },
  iconButton: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  scorePill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: 'rgba(0,0,0,0.25)',
    borderRadius: 999,
    paddingVertical: 5,
    paddingHorizontal: 10,
  },
  score: { color: ON_FELT, fontFamily: font.score, fontSize: 16 },
  us: { color: '#F2C94C' },
  scoreSep: { color: ON_FELT_MUTED },
  handNo: { color: ON_FELT_MUTED, fontFamily: font.medium, fontSize: 12 },
  body: { flex: 1 },
  half: { flex: 1 },
  mortos: { alignItems: 'center', gap: 3 },
  morto: { alignItems: 'center', justifyContent: 'center' },
  mortoGone: { opacity: 0.5 },
  mortoEmpty: { width: 30, height: 20, borderRadius: 3, borderWidth: 1, borderStyle: 'dashed', borderColor: 'rgba(255,255,255,0.35)' },
  safeWide: { flex: 1 },
  wideTop: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 38, paddingHorizontal: 4 },
  wideTopMiddle: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-evenly', gap: 6 },
  wideMiddle: { flex: 1, flexDirection: 'row' },
  edge: { width: 64, justifyContent: 'center', alignItems: 'center' },
  wideMelds: { flex: 1, flexDirection: 'row', gap: 4 },
  halfPanel: { borderRadius: 8, borderWidth: 1, borderColor: 'rgba(255,255,255,0.10)', backgroundColor: 'rgba(0,0,0,0.06)' },
  wideStrip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 4, paddingTop: 2 },
  discardWide: {
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderRadius: 8,
    paddingHorizontal: 4,
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: 'auto',
  },
  laneInfo: { gap: 4, alignItems: 'center' },
  laneCol: { width: 140, gap: 4, paddingStart: 4, justifyContent: 'center' },
  laneTop: { flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center' },
  laneText: { color: ON_FELT_MUTED, fontFamily: font.medium, fontSize: 11, textAlign: 'center' },
  laneError: { color: '#FFB4A9' },
  scoreBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(0,0,0,0.28)',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  scoreBoxUs: { borderWidth: 1, borderColor: 'rgba(242,201,76,0.5)' },
  scoreBoxTeam: { color: ON_FELT, fontFamily: font.medium, fontSize: 11 },
  scoreBoxPoints: { color: ON_FELT, fontFamily: font.score, fontSize: 14 },
  sideSeat: { alignItems: 'center', gap: 4 },
  topSeat: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  sideName: { color: ON_FELT, fontFamily: font.medium, fontSize: 11, maxWidth: 84 },
  backStack: { height: 34 },
  backInStack: { position: 'absolute', top: 0 },
  countBubble: {
    position: 'absolute',
    end: -8,
    bottom: -6,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    backgroundColor: '#F4EFE2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  countBubbleText: { color: '#123A29', fontFamily: font.semibold, fontSize: 11 },
  avatarActive: { backgroundColor: 'rgba(242,201,76,0.35)', transform: [{ scale: 1.12 }] },
  // Your hand in a tray along the bottom: the cards run off its lower edge, their corners show.
  tray: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    height: 80,
    marginTop: 4,
    backgroundColor: 'rgba(255,255,255,0.10)',
    borderTopStartRadius: 12,
    borderTopEndRadius: 12,
    overflow: 'hidden',
  },
  trayMe: { width: 60, alignItems: 'center', gap: 4, paddingTop: 10 },
  trayHand: { flex: 1 },
  traySorts: { width: 40, alignItems: 'center', gap: 4, paddingTop: 6 },
  sortSquare: {
    width: 30,
    height: 20,
    borderRadius: 5,
    borderWidth: 1,
    borderColor: 'rgba(242,201,76,0.5)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sortGlyph: { color: '#F2C94C', fontFamily: font.semibold, fontSize: 10 },
  buttonSmall: { paddingHorizontal: 10, paddingVertical: 5 },
  buttonTextSmall: { fontSize: 12 },
  table: {
    flex: 1,
    backgroundColor: FELT,
    borderRadius: 26,
    borderWidth: 5,
    borderColor: '#5B3A22',
    paddingVertical: 6,
    overflow: 'hidden',
  },
  seatStrip: { flexDirection: 'row', justifyContent: 'space-between', gap: 4, paddingHorizontal: 4 },
  middle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 2 },
  piles: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: 'rgba(0,0,0,0.12)',
    borderRadius: 16,
    paddingVertical: 8,
    paddingHorizontal: 4,
    marginHorizontal: 2,
  },
  pile: { alignItems: 'center', gap: 2, borderRadius: 8, padding: 2 },
  discard: { flex: 1 },
  pileSpread: { alignSelf: 'stretch' },
  glow: { backgroundColor: 'rgba(242,201,76,0.25)' },
  pileLabel: { color: ON_FELT_MUTED, fontFamily: font.medium, fontSize: 10 },
  emptyPile: {
    width: CARD_SIZE.pile.w,
    height: CARD_SIZE.pile.h,
    borderRadius: 5,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: 'rgba(244,239,226,0.4)',
  },
  seat: {
    flexShrink: 1,
    alignItems: 'center',
    gap: 4,
    padding: 3,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: 'transparent',
    flexDirection: 'row',
  },
  seatNarrow: { flexDirection: 'column', gap: 2, paddingHorizontal: 2 },
  seatNameNarrow: { maxWidth: 54, fontSize: 10 },
  seatCards: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  seatActive: { borderColor: '#F2C94C', backgroundColor: 'rgba(242,201,76,0.15)' },
  avatar: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.3)',
  },
  avatarText: { color: ON_FELT, fontFamily: font.semibold, fontSize: 12 },
  seatName: { flexShrink: 1, color: ON_FELT, fontFamily: font.medium, fontSize: 11, maxWidth: 80 },
  seatCount: { color: ON_FELT_MUTED, fontFamily: font.score, fontSize: 13 },
  statusArea: { minHeight: 34, justifyContent: 'center', alignItems: 'center', paddingTop: 4 },
  status: { color: ON_FELT_MUTED, fontFamily: font.semibold, fontSize: 13 },
  statusMine: { color: '#F2C94C' },
  last: { color: 'rgba(244,239,226,0.55)', fontFamily: font.regular, fontSize: 11 },
  error: { backgroundColor: 'rgba(192,38,45,0.9)', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6 },
  errorText: { color: '#FFFFFF', fontFamily: font.medium, fontSize: 12, textAlign: 'center' },
  handHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 6 },
  sorts: { flexDirection: 'row', gap: 4 },
  sortChip: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, borderWidth: 1, borderColor: 'rgba(242,201,76,0.5)' },
  sortChipOn: { backgroundColor: '#F2C94C', borderColor: '#F2C94C' },
  sortOn: { color: '#123A29' },
  handLabel: { color: ON_FELT_MUTED, fontFamily: font.medium, fontSize: 11 },
  sort: { color: '#F2C94C', fontFamily: font.medium, fontSize: 11 },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    justifyContent: 'center',
    minHeight: 44,
    alignItems: 'center',
    paddingBottom: 4,
  },
  button: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 999 },
  buttonGold: { backgroundColor: '#F2C94C' },
  buttonLight: { backgroundColor: 'rgba(255,255,255,0.16)' },
  buttonOff: { opacity: 0.4 },
  buttonText: { color: ON_FELT, fontFamily: font.semibold, fontSize: 14 },
})

const cardLabel = (id: number): string => {
  const c = cards.cardOf(id)
  return `${rankLabel(c.rank)}${SUIT_SYMBOL[c.suit]}`
}
