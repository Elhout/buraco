import { Ionicons } from '@expo/vector-icons'
import { cards } from '@buraco/shared'
import { useLocalSearchParams } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import Animated, { FadeIn } from 'react-native-reanimated'
import { ActivityIndicator, I18nManager, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { goBackOr } from '@/features/auth/screens/BackButton'
import { useClubMembers } from '@/features/clubs/members'
import { useCurrentClub } from '@/features/clubs/ClubProvider'
import { formatNumber } from '@/lib/format'
import { canLockOrientation, lockLandscape, lockPortrait } from '@/lib/orientation'
import { font } from '@/theme/tokens'
import { REPLAY_DAYS, type ReplayFrame, useReplay, useReplayTable } from './api'
import { lastMoveText } from './CardTable'
import { FlightLayer, type FlightLayerHandle } from './FlightLayer'
import { handStart, sortHand } from './model'
import { CardBack, PlayingCard } from './PlayingCard'
import { setSoundEnabled, useSoundEnabled } from './sounds'
import { type Rect, flightSpecs, measureAll } from './tableFlights'
import { ON_FELT, ON_FELT_MUTED, TableMelds, type ZoneView } from './TableMelds'
import { useTableMotion } from './useTableMotion'

/** How long each move shows while the replay plays by itself. */
const STEP_MS = 900

/**
 * /cards/replay/[id]: a finished table move by move, with every player's cards face up. Kept for
 * REPLAY_DAYS days after the game (the database deletes it then). Played sideways like a table.
 */
export function ReplayScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const tableId = id ?? ''
  const { club } = useCurrentClub()
  const { nameOf } = useClubMembers(club.id)
  const table = useReplayTable(tableId)
  const replay = useReplay(tableId)
  const seats = table.data?.seats ?? []
  return (
    <ReplayView
      frames={replay.data ?? []}
      loading={replay.isLoading}
      seatName={(seat) => nameOf(seats.find((s) => s.seat === seat)?.userId ?? null)}
      // Opened straight from a link (or after a reload) there is nothing to go back to.
      onBack={() => goBackOr('/cards')}
    />
  )
}

/** The replay itself: the frames, step or play through them. */
export function ReplayView({
  frames,
  loading,
  seatName,
  onBack,
}: {
  frames: readonly ReplayFrame[]
  loading: boolean
  seatName: (seat: number) => string
  onBack: () => void
}) {
  const { t } = useTranslation('cards')
  const [i, setI] = useState(0)
  const [playing, setPlaying] = useState(false)
  const window = useWindowDimensions()
  const landscape = window.width > window.height

  useEffect(() => {
    lockLandscape()
    return lockPortrait
  }, [])
  const last = frames.length - 1
  useEffect(() => {
    if (!playing) return
    const timer = setInterval(() => setI((k) => Math.min(k + 1, last)), STEP_MS)
    return () => clearInterval(timer)
  }, [playing, last])
  if (playing && i >= last) setPlaying(false)

  const back = onBack

  if (!landscape && (Platform.OS === 'web' || canLockOrientation)) {
    return (
      <View style={[styles.root, styles.center]}>
        <Ionicons name="phone-landscape-outline" size={64} color="#F2C94C" />
        <Text style={styles.title}>{t('turnPhone.title')}</Text>
        <Text style={styles.muted}>{t('turnPhone.body')}</Text>
        <Pill label={t('back')} onPress={back} />
      </View>
    )
  }
  if (loading) {
    return (
      <View style={[styles.root, styles.center]}>
        <ActivityIndicator color={ON_FELT} />
      </View>
    )
  }
  const frame = frames[Math.min(i, last)]
  if (!frame) {
    return (
      <View style={[styles.root, styles.center]}>
        <Text style={styles.title}>{t('replay.gone')}</Text>
        <Text style={styles.muted}>{t('replay.goneBody', { n: REPLAY_DAYS })}</Text>
        <Pill label={t('back')} onPress={back} />
      </View>
    )
  }

  return (
    <ReplayBoard
      frames={frames}
      frame={frame}
      i={Math.min(i, last)}
      setI={setI}
      playing={playing}
      setPlaying={setPlaying}
      seatName={seatName}
      back={back}
      width={window.width}
      height={window.height}
    />
  )
}

/** One moment of the replay on the table; cards fly and sound from one move to the next. */
function ReplayBoard({
  frames,
  frame,
  i,
  setI,
  playing,
  setPlaying,
  seatName,
  back,
  width,
  height,
}: {
  frames: readonly ReplayFrame[]
  frame: ReplayFrame
  i: number
  setI: (next: number | ((k: number) => number)) => void
  playing: boolean
  setPlaying: (on: boolean) => void
  seatName: (seat: number) => string
  back: () => void
  width: number
  height: number
}) {
  const { t } = useTranslation('cards')
  const last = frames.length - 1
  const window = { width, height }
  const v = frame.view
  const over = v.phase === 'over'
  const result = over ? v.results[v.results.length - 1] : undefined
  const caption = over
    ? v.winner
      ? t('replay.won', { team: v.winner })
      : t('replay.handOver', { n: formatNumber(v.handNo) })
    : v.lastMove
      ? lastMoveText(t, v.lastMove, seatName(v.lastMove.seat))
      : t('replay.dealt', { n: formatNumber(v.handNo) })
  const pile = v.discard.slice(-6)
  const nameWidth = Math.min(110, window.width * 0.12)
  const handWidth = Math.max(160, window.width * 0.42 - nameWidth)
  // The four hands share the height under the top bar: cards as tall as a row allows.
  const cardH = Math.max(40, Math.min(72, (window.height - 70) / 4 - 10))
  const cardW = Math.round(cardH * 0.71)
  const shown = ([0, 1, 2, 3] as const).map((seat) => sortHand(frame.hands[seat] ?? [], 'suit'))

  // Cards fly only for the next move; stepping back or jumping to another hand just shows it.
  const [step, setStep] = useState({ i, forward: true })
  const forward = step.i === i ? step.forward : i === step.i + 1
  if (step.i !== i) setStep({ i, forward })
  const motion = useTableMotion({ view: v, hands: { 0: shown[0], 1: shown[1], 2: shown[2], 3: shown[3] }, me: null, animate: forward })
  const soundOn = useSoundEnabled()
  const flightLayer = useRef<FlightLayerHandle>(null)
  const [anchors] = useState(() => new Map<string, ZoneView>())
  const anchorRef =
    (key: string) =>
    (view: ZoneView | null): void => {
      if (view) anchors.set(key, view)
      else anchors.delete(key)
    }
  // Where each card sat in the hands before this move, to fly from there.
  const hands = useRef({ now: shown, before: shown })
  useEffect(() => {
    hands.current = { now: shown, before: hands.current.now }
    const flights = motion.plan.flights
    const layer = flightLayer.current
    if (flights.length === 0 || !layer) return
    const { now, before } = hands.current
    layer.measure((ox, oy) =>
      measureAll(anchors, (rects: Map<string, Rect>) => {
        const point = (held: readonly (readonly number[])[], seat: number, card: number) => {
          const r = rects.get(`seat${seat}`)
          const ids = held[seat] ?? []
          const k = ids.indexOf(card)
          if (!r || k < 0) return null
          return { x: r.x + k * handStep(ids.length, r.w, cardW) + cardW / 2, y: r.y + r.h / 2 }
        }
        layer.launch(
          flightSpecs(flights, {
            rects,
            origin: { x: ox, y: oy },
            scales: { hand: cardW / PILE_CARD.w, seat: 1, meld: 1, morto: 0.6 },
            seatKey: (seat) => `seat${seat}`,
            open: () => true,
            cardPoint: (seat, card) => point(now, seat, card),
            leftFrom: (seat, card) => point(before, seat, card),
          }),
        )
      }),
    )
    // Once per frame shown: `i` and the plan's `seq` name it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [i, motion.seq])
  const arrive = motion.plan.arrive

  return (
    <View style={styles.root}>
      <SafeAreaView style={styles.safe} edges={['left', 'right', 'top', 'bottom']}>
        <View style={styles.top}>
          <Pressable onPress={back} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('back')} style={styles.icon}>
            <Ionicons name={I18nManager.isRTL ? 'arrow-forward' : 'arrow-back'} size={20} color={ON_FELT} />
          </Pressable>
          <Text style={styles.heading}>{t('replay.title')}</Text>
          <Text style={styles.muted}>{t('handNo', { n: formatNumber(v.handNo) })}</Text>
          <Text style={[styles.score, { color: TEAM_TINT.A }]}>A {formatNumber(v.totals.A)}</Text>
          <Text style={[styles.score, { color: TEAM_TINT.B }]}>B {formatNumber(v.totals.B)}</Text>
          <Pressable
            onPress={() => setSoundEnabled(!soundOn)}
            hitSlop={8}
            accessibilityRole="switch"
            accessibilityState={{ checked: soundOn }}
            accessibilityLabel={t('sound.toggle')}
            style={styles.icon}>
            <Ionicons name={soundOn ? 'volume-high-outline' : 'volume-mute-outline'} size={18} color={soundOn ? ON_FELT : ON_FELT_MUTED} />
          </Pressable>
          <View style={styles.controls}>
            <Control icon="play-skip-back" label={t('replay.prevHand')} onPress={() => setI(handStart(frames, i, -1))} />
            <Control icon="chevron-back" label={t('replay.prev')} onPress={() => setI((k) => Math.max(0, k - 1))} />
            <Control
              icon={playing ? 'pause' : 'play'}
              label={playing ? t('replay.pause') : t('replay.play')}
              gold
              onPress={() => {
                if (!playing && i >= last) setI(0)
                setPlaying(!playing)
              }}
            />
            <Control icon="chevron-forward" label={t('replay.next')} onPress={() => setI((k) => Math.min(last, k + 1))} />
            <Control icon="play-skip-forward" label={t('replay.nextHand')} onPress={() => setI(handStart(frames, i, 1))} />
            <Text style={styles.muted}>
              {formatNumber(i + 1)} / {formatNumber(frames.length)}
            </Text>
          </View>
        </View>
        <View style={styles.middle}>
          {/* Every player's hand, in play order; the one on turn is marked. */}
          <View style={styles.hands}>
            {([0, 1, 2, 3] as const).map((seat) => (
              <HandRow
                key={seat}
                name={seatName(seat)}
                team={cards.teamOfSeat(seat)}
                active={!over && v.turn === seat}
                ids={shown[seat] ?? []}
                arrive={arrive}
                anchor={anchorRef(`seat${seat}`)}
                width={handWidth}
                nameWidth={nameWidth}
                cardH={cardH}
              />
            ))}
          </View>
          <View style={styles.melds}>
            <TableMelds melds={v.melds} team="A" label={t('replay.team', { team: 'A' })} anchorRef={anchorRef} arrive={arrive} />
            <TableMelds melds={v.melds} team="B" label={t('replay.team', { team: 'B' })} anchorRef={anchorRef} arrive={arrive} />
          </View>
          <View style={styles.lane}>
            <View ref={anchorRef('stock')} collapsable={false}>
              <CardBack w={40} h={56} count={v.stockCount} />
            </View>
            <View ref={anchorRef('pile')} collapsable={false} style={styles.pile}>
              {pile.length === 0 ? <View style={styles.emptyPile} /> : null}
              {pile.map((id, k) => (
                <Animated.View
                  key={id}
                  ref={k === pile.length - 1 ? anchorRef('pileTop') : undefined}
                  collapsable={false}
                  entering={arrive.has(id) ? FadeIn.duration(120).delay(arrive.get(id) ?? 0) : undefined}
                  style={k > 0 ? styles.pileOverlap : null}>
                  <PlayingCard id={id} dims={PILE_CARD} />
                </Animated.View>
              ))}
            </View>
            <Text style={styles.muted}>{t('replay.pile', { n: formatNumber(v.discard.length) })}</Text>
            <Text style={styles.caption} numberOfLines={4}>
              {caption}
            </Text>
            {result ? (
              <Text style={styles.caption}>
                A {formatNumber(result.score.A.total + result.minimumPenalty.A)} · B{' '}
                {formatNumber(result.score.B.total + result.minimumPenalty.B)}
              </Text>
            ) : null}
          </View>
        </View>
      </SafeAreaView>
      <FlightLayer ref={flightLayer} w={PILE_CARD.w} h={PILE_CARD.h} />
    </View>
  )
}

const PILE_CARD = { w: 36, h: 50 }
/** How far apart a replay hand's cards sit in the room it has. */
const handStep = (count: number, width: number, cardW: number): number =>
  count > 1 ? Math.min(cardW + 2, (width - cardW) / (count - 1)) : 0

const TEAM_TINT: Readonly<Record<cards.CardTeam, string>> = { A: '#F2A27A', B: '#9DC1EC' }

function HandRow({
  name,
  team,
  active,
  ids,
  arrive,
  anchor,
  width,
  nameWidth,
  cardH,
}: {
  name: string
  team: cards.CardTeam
  active: boolean
  ids: readonly number[]
  arrive: ReadonlyMap<number, number>
  anchor: (view: ZoneView | null) => void
  width: number
  nameWidth: number
  cardH: number
}) {
  const h = cardH
  const w = Math.round(h * 0.71)
  const step = handStep(ids.length, width, w)
  return (
    <View style={[styles.handRow, active && styles.handActive]}>
      <View style={{ width: nameWidth }}>
        <Text style={[styles.name, { color: TEAM_TINT[team] }]} numberOfLines={1}>
          {name}
        </Text>
        <Text style={styles.muted}>{formatNumber(ids.length)}</Text>
      </View>
      <View ref={anchor} collapsable={false} style={{ width, height: h, direction: 'ltr' }}>
        {ids.map((id, k) => (
          <Animated.View
            key={id}
            entering={arrive.has(id) ? FadeIn.duration(120).delay(arrive.get(id) ?? 0) : undefined}
            style={[styles.handCard, { left: k * step }]}>
            <PlayingCard id={id} dims={{ w, h }} />
          </Animated.View>
        ))}
      </View>
    </View>
  )
}

function Control({
  icon,
  label,
  onPress,
  gold,
}: {
  icon: keyof typeof Ionicons.glyphMap
  label: string
  onPress: () => void
  gold?: boolean
}) {
  // Arrows point the way the replay moves, whatever the language direction.
  return (
    <Pressable
      onPress={onPress}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.control, gold && styles.controlGold, pressed && { opacity: 0.6 }]}>
      <Ionicons name={icon} size={18} color={gold ? '#123A29' : ON_FELT} />
    </Pressable>
  )
}

function Pill({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={styles.pill}>
      <Text style={styles.pillText}>{label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#123A29' },
  center: { alignItems: 'center', justifyContent: 'center', gap: 14, padding: 32 },
  safe: { flex: 1, paddingHorizontal: 8 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 },
  icon: { padding: 6 },
  heading: { color: ON_FELT, fontFamily: font.semibold, fontSize: 15 },
  title: { color: ON_FELT, fontFamily: font.semibold, fontSize: 20, textAlign: 'center' },
  muted: { color: ON_FELT_MUTED, fontFamily: font.regular, fontSize: 12 },
  score: { fontFamily: font.semibold, fontSize: 14 },
  controls: { flexDirection: 'row', alignItems: 'center', gap: 6, marginStart: 'auto', direction: 'ltr' },
  control: {
    width: 34,
    height: 30,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  controlGold: { backgroundColor: '#F2C94C' },
  middle: { flex: 1, flexDirection: 'row', gap: 6 },
  hands: { justifyContent: 'space-around', gap: 4 },
  handRow: { flexDirection: 'row', alignItems: 'center', gap: 6, padding: 3, borderRadius: 8 },
  handActive: { backgroundColor: 'rgba(242,201,76,0.16)' },
  handCard: { position: 'absolute', top: 0 },
  name: { fontFamily: font.semibold, fontSize: 12 },
  melds: { flex: 1, flexDirection: 'row', gap: 4 },
  lane: { width: 120, alignItems: 'center', gap: 6, paddingTop: 4 },
  pile: { flexDirection: 'row', direction: 'ltr', minHeight: 50 },
  pileOverlap: { marginStart: -24 },
  emptyPile: { width: 36, height: 50, borderRadius: 4, borderWidth: 1, borderStyle: 'dashed', borderColor: ON_FELT_MUTED },
  caption: { color: ON_FELT, fontFamily: font.regular, fontSize: 12, textAlign: 'center' },
  pill: { paddingHorizontal: 18, paddingVertical: 10, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.1)' },
  pillText: { color: ON_FELT, fontFamily: font.semibold, fontSize: 14 },
})
