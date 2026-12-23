import { Ionicons } from '@expo/vector-icons'
import { useQueryClient } from '@tanstack/react-query'
import { router } from 'expo-router'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { I18nManager, Pressable, StyleSheet } from 'react-native'
import { Banner, type BannerTone, Button, EmptyState, Row, Screen, Text } from '@/components/ui'
import { useUserId } from '@/features/auth/SessionProvider'
import { useCurrentClub } from '@/features/clubs/ClubProvider'
import { useClubMembers } from '@/features/clubs/members'
import { useGame } from '@/features/game/api'
import type { GameView, RoundView } from '@/features/game/model'
import { GameComments } from '@/features/game/comments/GameComments'
import { PlayAgainButton } from '@/features/game/PlayAgainButton'
import { ShareGameButton } from '@/features/game/share/ShareGameButton'
import { qk } from '@/lib/queryKeys'
import { HIT, color, space } from '@/theme/tokens'
import { ErrorBlock, LoadingBlock } from '../ui'
import { AuditLog } from './AuditLog'
import { DeleteGameSheet, EditRoundSheet } from './OwnerSheets'
import { RoundsList } from './RoundsList'
import { ScoreHeader } from './ScoreHeader'
import { SeatsPanel } from './SeatsPanel'

type NoteKey = 'ghost' | 'partly' | 'abandoned' | 'expired' | 'inProgress'

function noteOf(view: GameView): { key: NoteKey; tone: BannerTone } | null {
  const { status, verified } = view.game
  if (status === 'abandoned') return { key: 'abandoned', tone: 'danger' }
  if (status === 'expired') return { key: 'expired', tone: 'warning' }
  if (status !== 'finished') return { key: 'inProgress', tone: 'info' }
  // Every finished game counts (no PIN verification any more).
  void verified
  return null
}

/** Back control at the start edge, then the screen title. */
function TitleRow() {
  const { t } = useTranslation(['history', 'common'])
  return (
    <Row gap={space.xs}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('detail.back')}
        hitSlop={8}
        style={styles.back}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/history'))}>
        <Ionicons name={I18nManager.isRTL ? 'chevron-forward' : 'chevron-back'} size={26} color={color.ink} />
      </Pressable>
      <Text variant="display" accessibilityRole="header">
        {t('detail.title')}
      </Text>
    </Row>
  )
}

/** Game detail: totals, players and verification, every round, and the audit log. */
export function GameDetailScreen({ gameId }: { gameId: string }) {
  const { t } = useTranslation(['history', 'common'])
  const userId = useUserId()
  const { club, role } = useCurrentClub()
  const [editing, setEditing] = useState<RoundView | null>(null)
  const [deleting, setDeleting] = useState(false)
  const client = useQueryClient()
  const { nameOf } = useClubMembers(club.id)
  const game = useGame(gameId, { live: false })
  const view = game.view

  const refresh = (): void => {
    void client.invalidateQueries({ queryKey: qk.game(gameId) })
    void client.invalidateQueries({ queryKey: qk.historyAll(club.id) })
    void client.invalidateQueries({ queryKey: qk.stats(club.id) })
  }

  if (game.isPending) {
    return (
      <Screen>
        <TitleRow />
        <LoadingBlock />
      </Screen>
    )
  }
  if (!view) {
    return (
      <Screen>
        <TitleRow />
        {game.error ? <ErrorBlock error={game.error} onRetry={() => void game.refetch()} /> : <EmptyState title={t('empty.title')} />}
      </Screen>
    )
  }

  const note = noteOf(view)
  // Only the owner can correct or remove a game; tournament games feed the standings, so they stay.
  const ownerTools = role === 'owner' && view.game.tournament_match_id === null
  // An online card game was scored by the server, hand by hand: its rounds are not edited.
  const editable = ownerTools && !view.game.from_cards && (view.game.status === 'finished' || view.game.status === 'live')
  return (
    <Screen refreshing={false} onRefresh={refresh}>
      <TitleRow />
      <ScoreHeader view={view} />
      <ShareGameButton view={view} />
      {view.game.status === 'finished' || view.game.status === 'abandoned' ? <PlayAgainButton view={view} variant="secondary" /> : null}
      {note ? <Banner tone={note.tone}>{t(`detail.notes.${note.key}`)}</Banner> : null}
      <SeatsPanel view={view} userId={userId} onVerified={refresh} />
      <RoundsList rounds={view.rounds} onEdit={editable ? setEditing : undefined} />
      <GameComments gameId={view.game.id} />
      <AuditLog view={view} nameOf={nameOf} />
      {ownerTools ? <Button label={t('detail.delete')} variant="danger" block onPress={() => setDeleting(true)} /> : null}
      {editing ? (
        <EditRoundSheet key={editing.id} gameId={gameId} clubId={club.id} round={editing} onClose={() => setEditing(null)} />
      ) : null}
      {ownerTools ? <DeleteGameSheet gameId={gameId} clubId={club.id} visible={deleting} onClose={() => setDeleting(false)} /> : null}
    </Screen>
  )
}

const styles = StyleSheet.create({
  back: { width: HIT, height: HIT, alignItems: 'center', justifyContent: 'center', marginStart: -space.md },
})
