// The card-table Edge Function's decisions: who may do what at a table, and what to save.
// Pure (no Deno APIs), tested in packages/db-tests/src/card-table-function.test.ts.
// The rules themselves are the shared engine (./cards, a generated copy of packages/shared/src/cards).

import * as cards from './cards/index.ts'

export type TableAction =
  { readonly action: 'start' } | { readonly action: 'move'; readonly move: cards.Move } | { readonly action: 'next_hand' }

export interface TableRequest {
  readonly tableId: string
  readonly action: TableAction
}

export interface LoadedTable {
  readonly table: { readonly id: string; readonly status: string; readonly version: number }
  readonly seats: readonly { readonly seat: number; readonly user_id: string }[]
  readonly state: cards.Match | null
}

export interface Commit {
  /** The version the table had when loaded; the save fails if it changed since. */
  readonly version: number
  readonly status: 'playing' | 'finished'
  readonly view: cards.TableView
  readonly state: cards.Match
  readonly hands: readonly (readonly number[])[]
}

export type TableError = 'invalid_request' | 'not_found' | 'not_seated' | 'table_closed' | 'not_full' | 'already_started' | cards.MoveError

export type Decision =
  | { readonly ok: true; readonly seat: cards.Seat; readonly commit: Commit }
  | { readonly ok: false; readonly status: number; readonly error: TableError }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The request body: `{table_id, action: 'start' | 'next_hand'}` or `{table_id, action: 'move', move}`. Null when malformed. */
export function parseTableRequest(body: unknown): TableRequest | null {
  if (typeof body !== 'object' || body === null) return null
  const o = body as Record<string, unknown>
  if (typeof o.table_id !== 'string' || !UUID.test(o.table_id)) return null
  if (o.action === 'start' || o.action === 'next_hand') return { tableId: o.table_id, action: { action: o.action } }
  if (o.action !== 'move') return null
  const move = cards.parseMove(o.move)
  return move ? { tableId: o.table_id, action: { action: 'move', move } } : null
}

const fail = (status: number, error: TableError): Decision => ({ ok: false, status, error })

const commitOf = (version: number, m: cards.Match): Commit => ({
  version,
  status: m.winner ? 'finished' : 'playing',
  view: cards.tableView(m),
  state: m,
  hands: m.hand.hands,
})

/** Decides what an action by `userId` does to the table; nothing is saved here. */
export function decide(loaded: LoadedTable | null, userId: string, action: TableAction, random: () => number): Decision {
  if (!loaded?.table) return fail(404, 'not_found')
  const mine = loaded.seats.find((s) => s.user_id === userId)
  if (!mine) return fail(403, 'not_seated')
  const seat = mine.seat as cards.Seat
  const { status, version } = loaded.table

  if (action.action === 'start') {
    if (status !== 'waiting') return fail(409, 'already_started')
    if (loaded.seats.length !== 4) return fail(409, 'not_full')
    return { ok: true, seat, commit: commitOf(version, cards.newMatch(random)) }
  }

  if (status !== 'playing' || !loaded.state) return fail(409, 'table_closed')
  try {
    const next = action.action === 'move' ? cards.matchStep(loaded.state, seat, action.move) : cards.nextHand(loaded.state, random)
    return { ok: true, seat, commit: commitOf(version, next) }
  } catch (e) {
    if (e instanceof cards.CardMoveError) return fail(422, e.code)
    throw e
  }
}

/** A random number in [0, 1) from the system's secure generator, for shuffling. */
export const secureRandom = (): number => crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32
