import { Ionicons } from '@expo/vector-icons'
import { router } from 'expo-router'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ActivityIndicator, I18nManager, Pressable, StyleSheet, TextInput, View } from 'react-native'
import { Avatar, Button, Card, Chevron, EmptyState, ErrorText, Screen, Segmented, Text } from '@/components/ui'
import { useUserId } from '@/features/auth/SessionProvider'
import { useCurrentClub } from '@/features/clubs/ClubProvider'
import { type Member, useClubMembers } from '@/features/clubs/members'
import { AddPlayerSheet } from '@/features/clubs/screens/AddPlayerSheet'
import { RoleChip } from '@/features/clubs/screens/RoleChip'
import { useOnlineMembers } from '@/features/lobby/presence'
import { KpiCards } from '@/features/players/KpiCards'
import { clubKpis } from '@/features/players/kpis'
import { RANKED_MIN_GAMES, type RosterRow, buildRoster, matchesName } from '@/features/players/roster'
import { useClubCardStats, useClubH2H, useClubPlayerStats, useStatsLive } from '@/features/stats/api'
import { DailyBoards } from '@/features/stats/DailyBoards'
import { type H2HRow, mostBeaten } from '@/features/stats/select'
import i18n from '@/i18n'
import { formatNumber, formatPercent } from '@/lib/format'
import { HIT, color, font, radius, space } from '@/theme/tokens'

/**
 * Players tab: the club leaderboard. Wins and losses per player and the opponent each beats most.
 * The Cards board ranks the same way over online card games only (they also count on the main board).
 */
export default function PlayersScreen() {
  const { t } = useTranslation('players')
  const current = useCurrentClub()
  const members = useClubMembers(current.club.id)
  const allStats = useClubPlayerStats(current.club.id)
  const cardStats = useClubCardStats(current.club.id)
  const h2h = useClubH2H(current.club.id)
  const online = useOnlineMembers(current.club.id)
  const [adding, setAdding] = useState(false)
  const [query, setQuery] = useState('')
  const [view, setView] = useState<'board' | 'cards' | 'daily'>('board')
  const me = useUserId()
  useStatsLive(current.club.id)
  const isAdmin = current.role === 'owner' || current.role === 'admin'
  const cards = view === 'cards'
  const stats = cards ? cardStats : allStats
  const board = view !== 'daily'
  const roster = buildRoster(members.members, stats.data ?? [], i18n.language)
  // Places come from the full board, so a search keeps everyone's real rank.
  const ranked = roster.map((p, i) => ({ p, rank: p.games > 0 && !p.isNew ? i + 1 : null }))
  const shown = ranked.filter(({ p }) => matchesName(p.name, query))

  const refresh = (): void => {
    void members.refetch()
    void allStats.refetch()
    void cardStats.refetch()
    void h2h.refetch()
  }

  return (
    <Screen
      title={t('title')}
      subtitle={t('subtitle', { count: roster.length, n: formatNumber(roster.length) })}
      refreshing={false}
      onRefresh={refresh}
      actions={isAdmin ? <Button label={t('add')} onPress={() => setAdding(true)} /> : undefined}>
      {members.isPending ? <ActivityIndicator color={color.inkMuted} /> : null}
      <ErrorText error={members.error ?? stats.error ?? h2h.error} />
      <Segmented
        value={view}
        onChange={setView}
        options={[
          { value: 'board', label: t('view.board') },
          { value: 'cards', label: t('view.cards') },
          { value: 'daily', label: t('view.daily') },
        ]}
      />
      {view === 'daily' ? <DailyBoards clubId={current.club.id} members={members.members} me={me} /> : null}
      {cards ? (
        <Text variant="caption" tone={color.inkMuted}>
          {t('cardsHow')}
        </Text>
      ) : null}
      {board ? <KpiCards kpis={clubKpis(stats.data ?? [])} nameOf={members.nameOf} /> : null}
      {board && roster.length > 0 ? <SearchBox value={query} onChange={setQuery} /> : null}
      {board && roster.length > 0 && shown.length === 0 ? (
        <EmptyState icon="search-outline" title={t('noMatch', { query: query.trim() })} />
      ) : null}
      {board && shown.length > 0 ? (
        <Text variant="caption" tone={color.inkMuted}>
          {t('rankingHow')}
        </Text>
      ) : null}
      {board && shown.length > 0 ? (
        <Card style={styles.card}>
          {shown.map(({ p, rank }, i) => (
            <View key={p.userId}>
              {p.isNew && !shown[i - 1]?.p.isNew ? (
                <Text variant="label" tone={color.inkMuted} style={styles.section}>
                  {t('newSection', { n: formatNumber(RANKED_MIN_GAMES) })}
                </Text>
              ) : i > 0 ? (
                <View style={styles.rule} />
              ) : null}
              <LeaderRow player={p} rank={rank} h2h={cards ? [] : (h2h.data ?? [])} nameOf={members.nameOf} online={online.has(p.userId)} />
            </View>
          ))}
        </Card>
      ) : null}
      {isAdmin ? <AddPlayerSheet clubId={current.club.id} visible={adding} onClose={() => setAdding(false)} /> : null}
    </Screen>
  )
}

/** Filters the board as you type; the ✕ clears it. */
function SearchBox({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { t } = useTranslation('players')
  return (
    <View style={styles.search}>
      <Ionicons name="search" size={18} color={color.inkFaint} />
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={t('search')}
        placeholderTextColor={color.inkFaint}
        selectionColor={color.accent}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
        style={styles.searchInput}
        accessibilityLabel={t('search')}
      />
      {value ? (
        <Pressable accessibilityRole="button" accessibilityLabel={t('clearSearch')} onPress={() => onChange('')} hitSlop={8}>
          <Ionicons name="close-circle" size={18} color={color.inkFaint} />
        </Pressable>
      ) : null}
    </View>
  )
}

interface LeaderRowProps {
  player: RosterRow<Member>
  /** Place on the board; null for players without a counted game. */
  rank: number | null
  h2h: readonly H2HRow[]
  nameOf: (userId: string | null) => string
  /** Has the app open right now. */
  online: boolean
}

function LeaderRow({ player: p, rank, h2h, nameOf, online }: LeaderRowProps) {
  const { t } = useTranslation('players')
  const me = useUserId()
  const victim = mostBeaten(h2h, p.userId)
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push({ pathname: '/player/[id]', params: { id: p.userId } })}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
      <Text variant="scoreSm" tone={rank === 1 ? color.accent : color.inkFaint} style={styles.rank}>
        {rank === null ? '–' : formatNumber(rank)}
      </Text>
      <Avatar name={p.name} url={p.avatarUrl} size={40} online={online} />
      <View style={styles.body}>
        <Text variant="bodyStrong" numberOfLines={1}>
          {p.userId === me ? t('you', { name: p.name }) : p.name}
        </Text>
        {p.games === 0 ? (
          <Text variant="caption" tone={color.inkFaint}>
            {t('noGames')}
          </Text>
        ) : (
          <View style={styles.record}>
            <Text variant="label" tone={color.success}>
              {t('won', { n: formatNumber(p.wins) })}
            </Text>
            <Text variant="label" tone={color.inkFaint}>
              ·
            </Text>
            <Text variant="label" tone={color.danger}>
              {t('lost', { n: formatNumber(p.losses) })}
            </Text>
          </View>
        )}
        {victim ? (
          <Text variant="caption" tone={color.inkMuted} numberOfLines={1}>
            {t('beatsMost', { name: nameOf(victim.opponentId), n: formatNumber(victim.wins) })}
          </Text>
        ) : null}
      </View>
      {p.role === 'admin' ? <RoleChip role="admin" /> : null}
      {p.games > 0 ? (
        <View style={styles.score} accessibilityLabel={t('winRateA11y', { rate: formatPercent(p.winRate) })}>
          <Text variant="bodyStrong" tone={rank === 1 ? color.accent : p.isNew ? color.inkMuted : color.ink}>
            {formatPercent(p.winRate)}
          </Text>
          {p.isNew ? (
            <Text variant="caption" tone={color.warning}>
              {t('provisional')}
            </Text>
          ) : null}
        </View>
      ) : null}
      <Chevron />
    </Pressable>
  )
}

const styles = StyleSheet.create({
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: HIT,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.lineStrong,
    backgroundColor: color.surface,
  },
  searchInput: {
    flex: 1,
    color: color.ink,
    fontFamily: font.regular,
    fontSize: 16,
    paddingVertical: space.sm,
    textAlign: I18nManager.isRTL ? 'right' : 'left',
  },
  card: { gap: 0, paddingVertical: space.xs, paddingHorizontal: space.md },
  rule: { height: StyleSheet.hairlineWidth, backgroundColor: color.line, marginStart: 28 + space.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md, minHeight: 64 },
  pressed: { opacity: 0.6 },
  rank: { width: 28, textAlign: 'center' },
  score: { alignItems: 'flex-end' },
  section: { paddingTop: space.md, paddingBottom: space.xs },
  body: { flex: 1, gap: space.xxs },
  record: { flexDirection: 'row', gap: space.xs, alignItems: 'center' },
})
