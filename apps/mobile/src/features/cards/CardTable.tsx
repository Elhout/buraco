import { Ionicons } from '@expo/vector-icons'
import { cards } from '@buraco/shared'
import * as Haptics from 'expo-haptics'
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import Animated, { FadeIn, FadeOut, LinearTransition, useReducedMotion } from 'react-native-reanimated'
import { I18nManager, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import { formatNumber } from '@/lib/format'
import { holdPage } from '@/lib/holdPage'
import { canLockOrientation, lockLandscape, lockPortrait } from '@/lib/orientation'
import { font } from '@/theme/tokens'
import { FlightLayer, type FlightLayerHandle } from './FlightLayer'
import { HAND_PAD_TOP, HAND_ROW_H, HandFan } from './HandFan'
import { HandResultSheet } from './HandResultSheet'
import { FLY_MS, fanPoint } from './motion'
import { type SoundAnchor, SoundButton, SoundPanel } from './SoundControls'
import { type Rect, flightSpecs, measureAll } from './tableFlights'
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
  fanLayout,
} from './model'
import { preloadCardImages } from './cardImages'
import { CARD_SIZE, CardBack, FELT, PlayingCard } from './PlayingCard'
import { ON_FELT, ON_FELT_MUTED, TableMelds, type ZoneView } from './TableMelds'
import { TurnTimer } from './TurnTimer'
import { useTableMotion } from './useTableMotion'
import type { SeatVoice, TableVoice } from './voice/useTableVoice'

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
  /** Live voice at this table (online tables only): the buttons, and who is muted or speaking. */
  readonly voice?: TableVoice | null
}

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
  voice = null,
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
  // Every card picture decoded up front, so a drawn card never shows blank for a moment.
  useEffect(() => preloadCardImages(), [])
  // On the web, the page itself must not slide around while you move cards.
  useEffect(() => holdPage(), [])
  const askToTurn = !landscape && (Platform.OS === 'web' || canLockOrientation)
  const [dismissed, setDismissed] = useState<number | null>(null)
  // Drop targets and where they were on screen when the drag started (mutable, never rendered).
  const [targets] = useState(() => ({
    zones: new Map<string, ZoneView>(),
    rects: new Map<string, Rect>(),
    // Places cards fly between (the stock, the pile, the seats, every combination).
    anchors: new Map<string, ZoneView>(),
    // Where a card of yours was when you played it (its centre on screen), so it flies from there.
    origins: new Map<number, { x: number; y: number }>(),
  }))
  const [soundPanel, setSoundPanel] = useState<SoundAnchor | null>(null)
  const [soundButtonAt, setSoundButtonAt] = useState<SoundAnchor | null>(null)
  // The microphone turned out to be blocked: open the panel, which says so.
  const micError = voice?.micError ?? false
  const [sawMicError, setSawMicError] = useState(false)
  if (micError !== sawMicError) {
    setSawMicError(micError)
    if (micError) setSoundPanel(soundButtonAt ?? { x: window.width - 40, y: 4, w: 32, h: 32 })
  }
  const still = useReducedMotion()
  const flightLayer = useRef<FlightLayerHandle>(null)
  // Cards you placed on the table as a plan: they show once their flight lands.
  const [placing, setPlacing] = useState<{ seq: number; ids: readonly number[]; arrive: ReadonlyMap<number, number> } | null>(null)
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
    // Felt at the tap, not when the server answers (online that is a moment later).
    void Haptics.selectionAsync()
    try {
      const outcome = await onMove(move)
      if (outcome === null) {
        setSelected([])
        setStaged(after)
        setError(null)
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
  /** Remembers where these cards of yours are now: the point you dropped them at, or their place in your hand. */
  const noteOrigins = (ids: readonly number[], at?: { x: number; y: number }): void => {
    if (at) {
      for (const id of ids) targets.origins.set(id, at)
      return
    }
    const hand = shownHand
    targets.zones.get('hand')?.measureInWindow((x, y, w) => {
      const layout = fanLayout(hand.length, Math.max(w, CARD_SIZE.hand.w), CARD_SIZE.hand.w)
      for (const id of ids) {
        const index = hand.indexOf(id)
        if (index < 0) continue
        const pt = fanPoint(layout, index, w, CARD_SIZE.hand.w, HAND_ROW_H, HAND_PAD_TOP)
        targets.origins.set(id, { x: x + pt.x + CARD_SIZE.hand.w / 2, y: y + pt.y + CARD_SIZE.hand.h / 2 })
      }
    })
  }
  const plan_ = (target: StageTarget, ids: readonly number[], at?: { x: number; y: number }): void => {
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
    noteOrigins(ids, at)
    setPlacing({ seq: (placing?.seq ?? 0) + 1, ids, arrive: new Map(ids.map((id) => [id, FLY_MS - 40])) })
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
  const discard = (id: number, at?: { x: number; y: number }): void => {
    // A throw (double tap or drag) never leaves the card chosen, even when it is refused: the
    // double tap's first tap chose it, and it would slip into the next combination unnoticed.
    setSelected((sel) => sel.filter((x) => x !== id))
    if (!myPlay) {
      setError(myTurn ? 'draw_first' : 'not_your_turn')
      return
    }
    noteOrigins([id], at)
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
      else discard(id, { x, y })
    } else if (hit === 'side') plan_('new', group, { x, y })
    else if (hit.startsWith('meld:')) plan_(Number(hit.slice(5)), group, { x, y })
    else if (hit.startsWith('planned:')) plan_({ planned: Number(hit.slice(8)) }, group, { x, y })
  }

  const anchorRef =
    (key: string) =>
    (v: ZoneView | null): void => {
      if (v) targets.anchors.set(key, v)
      else targets.anchors.delete(key)
    }
  // Sideways the pile strip is wide but short: slightly smaller cards, all of them visible. On a
  // short screen (most phones are 320 to 360 points high sideways) the stock and the pile shrink
  // further, so the line under them (whose turn it is, why a card was refused) is not cut off.
  const pileH = Math.max(46, Math.min(70, Math.floor((window.height - 236) / 2)))
  const pileDims = landscape ? { w: Math.round((pileH * 5) / 7), h: pileH } : CARD_SIZE.pile
  // What moves and sounds for the move that just happened (every seat's, not only yours).
  const motion = useTableMotion({ view, hands: { [mySeat]: [...shownHand, ...planned] }, staged: planned, me: mySeat, watching })
  // The latest of what a flight needs to find its ends, for effects that run once per move.
  const live = useRef({ shownHand, mySeat, plan, pileDims })
  useLayoutEffect(() => {
    live.current = { shownHand, mySeat, plan, pileDims }
  })
  const launch = (build: (rects: Map<string, Rect>, origin: { x: number; y: number }) => void): void => {
    const layer = flightLayer.current
    if (!layer) return
    const views = new Map<string, ZoneView>(targets.anchors)
    for (const [key, v] of targets.zones) views.set(key === 'side' ? `side:${myTeam}` : key, v)
    layer.measure((ox, oy) => measureAll(views, (rects) => build(rects, { x: ox, y: oy })))
  }
  const scales = { hand: CARD_SIZE.hand.w / pileDims.w, seat: 0.4, meld: 0.85, morto: 0.5 }
  useEffect(() => {
    const flights = motion.plan.flights
    if (flights.length === 0) return
    launch((rects, origin) => {
      const now = live.current
      const hand = rects.get('hand')
      const layout = hand ? fanLayout(now.shownHand.length, Math.max(hand.w, CARD_SIZE.hand.w), CARD_SIZE.hand.w) : null
      flightLayer.current?.launch(
        flightSpecs(flights, {
          rects,
          origin,
          scales,
          seatKey: (seat) => (seat === now.mySeat ? 'hand' : `seat${(seat - now.mySeat + 4) % 4}`),
          open: (seat) => seat === now.mySeat,
          cardPoint: (_, card) => {
            const index = now.shownHand.indexOf(card)
            if (!hand || !layout || index < 0) return null
            const pt = fanPoint(layout, index, hand.w, CARD_SIZE.hand.w, HAND_ROW_H, HAND_PAD_TOP)
            return { x: hand.x + pt.x + CARD_SIZE.hand.w / 2, y: hand.y + pt.y + CARD_SIZE.hand.h / 2 }
          },
          leftFrom: (_, card) => targets.origins.get(card) ?? null,
        }),
      )
      targets.origins.clear()
    })
    // Once per move: `seq` names it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [motion.seq])
  // Cards you just placed as a plan fly from your hand (or from where you dropped them) to their place.
  const placingSeq = placing?.seq ?? 0
  useEffect(() => {
    if (!placing || still) return
    launch((rects, origin) => {
      const now = live.current
      const specs = placing.ids.flatMap((id, i) => {
        const from = targets.origins.get(id)
        const at = now.plan.findIndex((p) => p.cards.includes(id))
        const play = now.plan[at]
        const to = play ? rects.get(play.meld === 'new' ? `planned:${at}` : `meld:${play.meld}`) : undefined
        if (!from || !to) return []
        return [
          {
            card: id,
            flip: false,
            delay: i * 30,
            duration: FLY_MS - 60,
            from: { x: from.x - origin.x, y: from.y - origin.y, scale: scales.hand },
            to: { x: to.x + to.w / 2 - origin.x, y: to.y + to.h / 2 - origin.y, scale: scales.meld },
          },
        ]
      })
      flightLayer.current?.launch(specs)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placingSeq])
  const arrive = motion.plan.arrive
  const meldArrive = placing && !still && placing.ids.some((id) => planned.has(id)) ? new Map([...placing.arrive, ...arrive]) : arrive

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
        anchor={anchorRef(`seat${offset}`)}
        voice={voice?.seat(s) ?? 'off'}
      />
    )
  }

  const stockEl = (
    <Pressable
      disabled={!myDraw || busy}
      onPress={() => void act({ type: 'draw' })}
      // Pressed, the stock dips at once: the tap is seen before the card has flown.
      style={({ pressed }) => [styles.pile, myDraw && styles.glow, pressed && styles.pressedPile]}
      accessibilityRole="button"
      accessibilityLabel={t('actions.draw')}
      testID="stock">
      <View ref={anchorRef('stock')} collapsable={false}>
        <CardBack w={pileDims.w} h={pileDims.h} count={view.stockCount} />
      </View>
      <Text style={styles.pileLabel}>{t('stock')}</Text>
    </Pressable>
  )
  // The two mortos, crosswise beside the stock: each one shows until a team takes it.
  const mortosEl = (
    <View
      ref={anchorRef('morto')}
      collapsable={false}
      style={styles.mortos}
      accessibilityLabel={t('mortosLeft', { count: view.mortos.filter(Boolean).length })}>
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
      <View
        ref={anchorRef('pile')}
        collapsable={false}
        style={[styles.pileSpread, { height: pileDims.h + 6 }]}
        onLayout={(e) => setPileWidth(e.nativeEvent.layout.width)}>
        {pile.length === 0 ? <View style={[styles.emptyPile, { width: pileDims.w, height: pileDims.h }]} /> : null}
        {pile.map((id, i) => {
          const j = pileJitter(id)
          const left = (pileWidth - (pileDims.w + spread.step * (pile.length - 1))) / 2 + i * spread.step
          return (
            <Animated.View
              key={id}
              entering={FadeIn.duration(140).delay(arrive.get(id) ?? 0)}
              exiting={FadeOut.duration(80)}
              layout={LinearTransition.duration(160)}
              style={{ position: 'absolute', left, top: 3 + j.dy, transform: [{ rotate: `${j.rotate}deg` }] }}>
              <View ref={i === pile.length - 1 ? anchorRef('pileTop') : undefined} collapsable={false}>
                <PlayingCard id={id} dims={pileDims} />
              </View>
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
  const themMelds = (
    <TableMelds
      melds={view.melds}
      team={theirTeam}
      label={sideLabel('table.them', theirTeam)}
      weight={weight(theirTeam)}
      anchorRef={anchorRef}
      arrive={arrive}
    />
  )
  const usMelds = (
    <TableMelds
      melds={view.melds}
      team={myTeam}
      weight={usWeight}
      label={sideLabel('table.us', myTeam)}
      onNew={myPlay && selected.length > 0 ? () => plan_('new', selected) : undefined}
      staged={plan}
      zoneRef={zoneRef}
      anchorRef={anchorRef}
      arrive={meldArrive}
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
      arrive={arrive}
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
      return (
        <TopSeat
          name={seatName(s)}
          count={view.handCounts[s] ?? 0}
          active={!over && view.turn === s}
          team={cards.teamOfSeat(s)}
          anchor={anchorRef(`seat${offset}`)}
          voice={voice?.seat(s) ?? 'off'}
        />
      )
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
        {/* Sideways the phone's status bar would sit over the table's top row (the back, sound and end
            buttons) and take their taps: it hides while the table is open (a swipe brings it back). */}
        <StatusBar hidden />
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
                anchor={anchorRef('seat2')}
                voice={voice?.seat(partner) ?? 'off'}
              />
              {sideSeat(3)}
            </View>
            {/* On a narrow phone the seats need the room more than the hand number does. */}
            {window.width >= 700 ? <Text style={styles.handNo}>{t('handNo', { n: formatNumber(view.handNo) })}</Text> : null}
            <SoundButton
              voice={voice}
              open={soundPanel !== null}
              onPress={(at) => {
                setSoundButtonAt(at)
                setSoundPanel((o) => (o ? null : at))
              }}
            />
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
                <VoiceMark state={voice?.seat(mySeat) ?? 'off'} />
              </View>
              {deadline && !over ? <TurnTimer deadline={deadline} onTimeout={onTimeout} /> : null}
            </View>
            <View style={styles.trayHand}>{handEl}</View>
            {voice?.canTalk ? (
              <View style={styles.trayVoice}>
                <VoiceButtons voice={voice} />
              </View>
            ) : null}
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
        <FlightLayer ref={flightLayer} w={pileDims.w} h={pileDims.h} />
        {soundPanel ? <SoundPanel voice={voice} at={soundPanel} onClose={() => setSoundPanel(null)} /> : null}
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
          <SoundButton
            voice={voice}
            open={soundPanel !== null}
            onPress={(at) => {
              setSoundButtonAt(at)
              setSoundPanel((o) => (o ? null : at))
            }}
          />
          {voice?.canTalk ? <VoiceButtons voice={voice} row /> : null}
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
      <FlightLayer ref={flightLayer} w={pileDims.w} h={pileDims.h} />
      {soundPanel ? <SoundPanel voice={voice} at={soundPanel} onClose={() => setSoundPanel(null)} /> : null}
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
  anchor,
  voice,
}: {
  name: string
  count: number
  active: boolean
  team: cards.CardTeam
  /** Stacked (avatar over name over cards), for the edges of a sideways table. */
  narrow: boolean
  /** Their cards: where flying cards leave from and land. */
  anchor: (view: ZoneView | null) => void
  voice: SeatVoice
}) {
  return (
    <View style={[styles.seat, narrow && styles.seatNarrow, active && styles.seatActive]}>
      <View style={[styles.avatar, { borderColor: team === 'A' ? '#E58A5B' : '#7FA8D9' }]}>
        <Text style={styles.avatarText}>{name.slice(0, 1).toUpperCase()}</Text>
        <VoiceMark state={voice} />
      </View>
      <Text style={[styles.seatName, narrow && styles.seatNameNarrow]} numberOfLines={1}>
        {name}
      </Text>
      <View style={styles.seatCards}>
        <View ref={anchor} collapsable={false}>
          <CardBack w={16} h={22} />
        </View>
        <Text style={styles.seatCount}>{count}</Text>
      </View>
    </View>
  )
}

/** Your partner across the top of the sideways table: avatar, name and how many cards they hold. */
function TopSeat({
  name,
  count,
  active,
  team,
  anchor,
  voice,
}: {
  name: string
  count: number
  active: boolean
  team: cards.CardTeam
  anchor: (view: ZoneView | null) => void
  voice: SeatVoice
}) {
  return (
    <View style={styles.topSeat}>
      <View style={[styles.avatar, active && styles.avatarActive, { borderColor: team === 'A' ? '#E58A5B' : '#7FA8D9' }]}>
        <Text style={styles.avatarText}>{name.slice(0, 1).toUpperCase()}</Text>
        <VoiceMark state={voice} />
      </View>
      <Text style={styles.sideName} numberOfLines={1}>
        {name}
      </Text>
      <View ref={anchor} collapsable={false}>
        <CardBack w={20} h={28} />
        <View style={styles.countBubble}>
          <Text style={styles.countBubbleText}>{count}</Text>
        </View>
      </View>
    </View>
  )
}

/** Beside a player's avatar: their microphone is muted, open, or they are speaking right now. */
function VoiceMark({ state }: { state: SeatVoice }) {
  const { t } = useTranslation('cards')
  if (state === 'off') return null
  return (
    <View
      style={[styles.voiceMark, state !== 'muted' && styles.voiceMarkOpen, state === 'speaking' && styles.voiceMarkSpeaking]}
      accessibilityLabel={t(`voice.seat.${state}`)}
      testID={`voice-${state}`}>
      <Ionicons name={state === 'muted' ? 'mic-off' : 'mic'} size={9} color={state === 'muted' ? ON_FELT_MUTED : '#123A29'} />
    </View>
  )
}

/** Your microphone, one tap away (muted until you tap it; never shown to someone watching). The others' voices and the game sounds are in the sound panel. */
function VoiceButtons({ voice, row = false }: { voice: TableVoice; row?: boolean }) {
  const { t } = useTranslation('cards')
  const micOn = !voice.muted
  return (
    <View style={[styles.voiceButtons, row && styles.voiceButtonsRow]}>
      <Pressable
        onPress={voice.toggleMic}
        hitSlop={6}
        accessibilityRole="switch"
        accessibilityState={{ checked: micOn }}
        accessibilityLabel={t(voice.micError ? 'voice.micBlocked' : micOn ? 'voice.micOn' : 'voice.micOff')}
        testID="voice-mic"
        style={[
          styles.voiceButton,
          micOn && styles.voiceButtonOn,
          voice.speaking && styles.voiceButtonSpeaking,
          voice.micError && styles.voiceButtonError,
          voice.connecting && styles.voiceButtonWaiting,
        ]}>
        <Ionicons name={micOn ? 'mic' : 'mic-off'} size={17} color={micOn ? '#123A29' : ON_FELT} />
      </Pressable>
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
  // On a narrow phone the names give way (they are cut short), never the cards or the buttons beside them.
  topSeat: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  sideName: { color: ON_FELT, fontFamily: font.medium, fontSize: 11, maxWidth: 84, flexShrink: 1 },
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
  trayVoice: { width: 38, alignItems: 'center', paddingTop: 6 },
  voiceButtons: { gap: 4, alignItems: 'center' },
  voiceButtonsRow: { flexDirection: 'row' },
  voiceButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: 'rgba(244,239,226,0.45)',
    backgroundColor: 'rgba(0,0,0,0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  voiceButtonOn: { backgroundColor: '#F2C94C', borderColor: '#F2C94C' },
  voiceButtonSpeaking: { borderColor: '#4FD18B', borderWidth: 2.5 },
  voiceButtonError: { borderColor: '#FF8A7A' },
  voiceButtonWaiting: { borderStyle: 'dashed' },
  voiceMark: {
    position: 'absolute',
    end: -7,
    bottom: -6,
    width: 15,
    height: 15,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#123A29',
    borderWidth: 1,
    borderColor: 'rgba(244,239,226,0.45)',
  },
  voiceMarkOpen: { backgroundColor: '#F2C94C', borderColor: '#F2C94C' },
  voiceMarkSpeaking: { backgroundColor: '#4FD18B', borderColor: '#FFFFFF', transform: [{ scale: 1.25 }] },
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
  pressedPile: { opacity: 0.7, transform: [{ scale: 0.95 }] },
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
