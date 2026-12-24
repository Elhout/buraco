import { cards } from '@buraco/shared'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { qk } from '@/lib/queryKeys'
import { useRealtimeInvalidate } from '@/lib/realtime'
import { rpc } from '@/lib/rpc'
import { supabase } from '@/lib/supabase'
import { type MoveOutcome, outcomeOf } from './model'

/**
 * Online card tables. Reads go straight to the tables (RLS: club members see tables and seats,
 * each player only their own hand). Seating goes through RPCs; every game action through the
 * card-table Edge Function, which checks it with the shared rules engine.
 */
export type TableStatus = 'waiting' | 'playing' | 'finished' | 'abandoned'

export interface CardSeat {
  readonly seat: cards.Seat
  readonly userId: string
}

/** The table view players see, with the current turn's deadline when the table has a turn timer. */
export type OnlineView = cards.TableView & { readonly deadline?: string | null }

/** Turn times a table can be opened with. */
export const TURN_SECONDS = [30, 45, 60] as const
export type TurnSeconds = (typeof TURN_SECONDS)[number]

export interface CardTableRow {
  readonly id: string
  readonly clubId: string
  /** Null once the member who opened it deleted their account. */
  readonly createdBy: string | null
  readonly status: TableStatus
  readonly view: OnlineView | null
  readonly turnSeconds: number | null
  readonly version: number
  readonly updatedAt: string
  readonly seats: readonly CardSeat[]
}

/** Tables untouched this long drop off the list (a game someone forgot to end). */
export const STALE_TABLE_MS = 12 * 60 * 60_000

const SELECT = 'id, club_id, created_by, status, view, turn_seconds, version, updated_at, card_table_seats(seat, user_id)'

type Raw = {
  id: string
  club_id: string
  created_by: string | null
  status: string
  view: unknown
  turn_seconds: number | null
  version: number
  updated_at: string
  card_table_seats: { seat: number; user_id: string }[]
}

const toRow = (r: Raw): CardTableRow => ({
  id: r.id,
  clubId: r.club_id,
  createdBy: r.created_by,
  status: r.status as TableStatus,
  view: (r.view as OnlineView | null) ?? null,
  turnSeconds: r.turn_seconds,
  version: r.version,
  updatedAt: r.updated_at,
  seats: [...r.card_table_seats].sort((a, b) => a.seat - b.seat).map((s) => ({ seat: s.seat as cards.Seat, userId: s.user_id })),
})

export async function fetchOpenTables(clubId: string): Promise<CardTableRow[]> {
  const { data, error } = await supabase
    .from('card_tables')
    .select(SELECT)
    .eq('club_id', clubId)
    .in('status', ['waiting', 'playing'])
    .gte('updated_at', new Date(Date.now() - STALE_TABLE_MS).toISOString())
    .order('updated_at', { ascending: false })
  if (error) throw error
  return (data as unknown as Raw[]).map(toRow)
}

export async function fetchTable(tableId: string): Promise<CardTableRow | null> {
  const { data, error } = await supabase.from('card_tables').select(SELECT).eq('id', tableId).maybeSingle()
  if (error) throw error
  return data ? toRow(data as unknown as Raw) : null
}

/** How long a finished table can be replayed (the database deletes older replays). */
export const REPLAY_DAYS = 3

/** Tables over in the last REPLAY_DAYS days that were played (a table ended before the deal has nothing to replay). */
export async function fetchRecentTables(clubId: string): Promise<CardTableRow[]> {
  const { data, error } = await supabase
    .from('card_tables')
    .select(SELECT)
    .eq('club_id', clubId)
    .in('status', ['finished', 'abandoned'])
    .not('view', 'is', null)
    .gte('updated_at', new Date(Date.now() - REPLAY_DAYS * 24 * 60 * 60_000).toISOString())
    .order('updated_at', { ascending: false })
    .limit(20)
  if (error) throw error
  return (data as unknown as Raw[]).map(toRow)
}

export function useRecentTables(clubId: string) {
  return useQuery({ queryKey: qk.cardRecent(clubId), queryFn: () => fetchRecentTables(clubId) })
}

/** One saved moment of a game: what everyone saw, plus every player's hand. */
export interface ReplayFrame {
  readonly version: number
  readonly view: OnlineView
  readonly hands: readonly (readonly number[])[]
}

/** Every saved moment of a finished table, oldest first (empty while it is played, or after REPLAY_DAYS). */
export async function fetchReplay(tableId: string): Promise<ReplayFrame[]> {
  const frames: ReplayFrame[] = []
  // Read in pages: a long game has more moves than one request returns.
  for (let from = 0; ; from += 500) {
    const { data, error } = await supabase
      .from('card_table_frames')
      .select('version, frame')
      .eq('table_id', tableId)
      .order('version')
      .range(from, from + 499)
    if (error) throw error
    for (const r of data) {
      const f = r.frame as unknown as { view: OnlineView; hands: number[][] }
      frames.push({ version: r.version, view: f.view, hands: f.hands })
    }
    if (data.length < 500) return frames
  }
}

export function useReplay(tableId: string) {
  return useQuery({ queryKey: qk.cardReplay(tableId), queryFn: () => fetchReplay(tableId), staleTime: Infinity })
}

/** The table's seats for a replay: read once, nothing live (the game is over). */
export function useReplayTable(tableId: string) {
  return useQuery({ queryKey: qk.cardReplayTable(tableId), queryFn: () => fetchTable(tableId), staleTime: Infinity })
}

/** The seat you watch at this table, or null (you may choose one, once). */
export async function fetchMyWatch(tableId: string, me: string): Promise<cards.Seat | null> {
  const { data, error } = await supabase.from('card_table_watchers').select('seat').eq('table_id', tableId).eq('user_id', me).maybeSingle()
  if (error) throw error
  return data ? (data.seat as cards.Seat) : null
}

export function useMyWatch(tableId: string, me: string) {
  return useQuery({ queryKey: qk.cardWatch(tableId), queryFn: () => fetchMyWatch(tableId, me) })
}

/**
 * Your own hand at the table, or the hand of the player you watch (RLS returns only that one), or
 * null before the deal / when you neither play nor watch.
 */
export async function fetchMyHand(tableId: string): Promise<{ cards: number[]; version: number } | null> {
  const { data, error } = await supabase.from('card_hands').select('cards, version').eq('table_id', tableId).maybeSingle()
  if (error) throw error
  return data ? { cards: data.cards, version: data.version } : null
}

export function useOpenTables(clubId: string) {
  const query = useQuery({ queryKey: qk.cardTables(clubId), queryFn: () => fetchOpenTables(clubId) })
  useRealtimeInvalidate(
    `cardTables:${clubId}`,
    [{ table: 'card_tables', filter: `club_id=eq.${clubId}` }, { table: 'card_table_seats' }],
    [qk.cardTables(clubId)],
  )
  return query
}

/** The table, its seats and your hand, kept live. */
export function useCardTable(tableId: string) {
  const table = useQuery({ queryKey: qk.cardTable(tableId), queryFn: () => fetchTable(tableId) })
  const hand = useQuery({ queryKey: qk.cardHand(tableId), queryFn: () => fetchMyHand(tableId) })
  const realtime = useRealtimeInvalidate(
    `cardTable:${tableId}`,
    [
      { table: 'card_tables', filter: `id=eq.${tableId}` },
      { table: 'card_table_seats', filter: `table_id=eq.${tableId}` },
      { table: 'card_hands', filter: `table_id=eq.${tableId}` },
    ],
    // The table's key covers the hand too (['cardTable', id] is the start of ['cardTable', id, 'hand']):
    // naming both would fetch the hand twice for every move at the table.
    [qk.cardTable(tableId)],
  )
  return { table, hand, realtime }
}

export const createTable = (clubId: string, turnSeconds: TurnSeconds | null): Promise<string> =>
  rpc('create_card_table', turnSeconds ? { p_club_id: clubId, p_turn_seconds: turnSeconds } : { p_club_id: clubId })
export const sitAt = (tableId: string, seat: cards.Seat): Promise<void> =>
  rpc('sit_card_table', { p_table_id: tableId, p_seat: seat }).then(() => undefined)
export const leaveTable = (tableId: string): Promise<void> => rpc('leave_card_table', { p_table_id: tableId }).then(() => undefined)
export const endTable = (tableId: string): Promise<void> => rpc('end_card_table', { p_table_id: tableId }).then(() => undefined)
/** Watch one player at a running table; you can never switch to another player at that table. */
export const watchSeat = (tableId: string, seat: cards.Seat): Promise<void> =>
  rpc('watch_card_table', { p_table_id: tableId, p_seat: seat }).then(() => undefined)

export type TableAction = { action: 'start' } | { action: 'next_hand' } | { action: 'timeout' } | { action: 'move'; move: cards.Move }

const errorCode = async (context: unknown): Promise<string | null> => {
  if (!(context instanceof Response)) return null
  try {
    const body: unknown = await context.json()
    const code = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).error : null
    return typeof code === 'string' ? code : null
  } catch {
    return null
  }
}

/** What the card-table Edge Function answers for a played action: the table as it is now and your hand. */
export interface Played {
  readonly version: number
  readonly view: OnlineView
  readonly hand: number[] | null
}

const playedOf = (data: unknown): Played | null => {
  if (typeof data !== 'object' || data === null) return null
  const d = data as Record<string, unknown>
  if (typeof d.version !== 'number' || typeof d.view !== 'object' || d.view === null) return null
  return { version: d.version, view: d.view as OnlineView, hand: Array.isArray(d.hand) ? (d.hand as number[]) : null }
}

/** Sends an action to the card-table Edge Function; null when it was played (with what it answered). */
export async function sendAction(tableId: string, action: TableAction, onPlayed?: (played: Played) => void): Promise<MoveOutcome> {
  try {
    const { data, error } = await supabase.functions.invoke('card-table', { body: { table_id: tableId, ...action } })
    if (!error) {
      const played = playedOf(data)
      if (played && onPlayed) onPlayed(played)
      return null
    }
    return outcomeOf(await errorCode((error as { context?: unknown }).context))
  } catch {
    return 'failed'
  }
}

/**
 * Sends an action and shows its result at once: the server's answer goes straight into the table
 * and your hand (no second trip to read them back), then both are re-read quietly in the background.
 * Realtime catches everyone else up.
 */
export function useTableActions(tableId: string) {
  const client = useQueryClient()
  return async (action: TableAction): Promise<MoveOutcome> => {
    // A read already on its way could land after the answer with the table as it was: drop it.
    const cancelled = client.cancelQueries({ queryKey: qk.cardTable(tableId) })
    const outcome = await sendAction(tableId, action, (played) => {
      client.setQueryData<CardTableRow | null>(qk.cardTable(tableId), (row) =>
        row && row.version < played.version ? { ...row, view: played.view, version: played.version } : row,
      )
      if (played.hand) {
        const cards = played.hand
        client.setQueryData<{ cards: number[]; version: number } | null>(qk.cardHand(tableId), (h) =>
          !h || h.version < played.version ? { cards, version: played.version } : h,
        )
      }
    })
    await cancelled
    void client.invalidateQueries({ queryKey: qk.cardWatch(tableId) })
    // Refreshes the hand as well: its key starts with the table's.
    void client.invalidateQueries({ queryKey: qk.cardTable(tableId) })
    return outcome
  }
}
