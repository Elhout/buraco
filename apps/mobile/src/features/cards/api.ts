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
  readonly createdBy: string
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
  created_by: string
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

/** Your own hand at the table (RLS returns only yours), or null before the deal / when not seated. */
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
    [qk.cardTable(tableId), qk.cardHand(tableId)],
  )
  return { table, hand, realtime }
}

export const createTable = (clubId: string, turnSeconds: TurnSeconds | null): Promise<string> =>
  rpc('create_card_table', turnSeconds ? { p_club_id: clubId, p_turn_seconds: turnSeconds } : { p_club_id: clubId })
export const sitAt = (tableId: string, seat: cards.Seat): Promise<void> =>
  rpc('sit_card_table', { p_table_id: tableId, p_seat: seat }).then(() => undefined)
export const leaveTable = (tableId: string): Promise<void> => rpc('leave_card_table', { p_table_id: tableId }).then(() => undefined)
export const endTable = (tableId: string): Promise<void> => rpc('end_card_table', { p_table_id: tableId }).then(() => undefined)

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

/** Sends an action to the card-table Edge Function; null when it was played. */
export async function sendAction(tableId: string, action: TableAction): Promise<MoveOutcome> {
  try {
    const { error } = await supabase.functions.invoke('card-table', { body: { table_id: tableId, ...action } })
    if (!error) return null
    return outcomeOf(await errorCode((error as { context?: unknown }).context))
  } catch {
    return 'failed'
  }
}

/** Sends an action and refreshes the table right away (Realtime catches everyone else up). */
export function useTableActions(tableId: string) {
  const client = useQueryClient()
  return async (action: TableAction): Promise<MoveOutcome> => {
    const outcome = await sendAction(tableId, action)
    await Promise.all([
      client.invalidateQueries({ queryKey: qk.cardTable(tableId) }),
      client.invalidateQueries({ queryKey: qk.cardHand(tableId) }),
    ])
    return outcome
  }
}
