// The card-table Edge Function's decisions: who may do what at a table, and what to save.
// Pure (no Deno APIs), tested in packages/db-tests/src/card-table-function.test.ts.
// The rules themselves are the shared engine (./cards, a generated copy of packages/shared/src/cards).

import * as cards from './cards/index.ts'

export type TableAction =
  | { readonly action: 'start' }
  | { readonly action: 'move'; readonly move: cards.Move }
  | { readonly action: 'next_hand' }
  /** The player on turn ran out of time: the computer plays their turn. */
  | { readonly action: 'timeout' }

/** What players see: the engine's table view, plus when the current turn's time runs out (ISO time, or null without a timer). */
export type OnlineView = cards.TableView & { readonly deadline: string | null }

export interface TableRequest {
  readonly tableId: string
  readonly action: TableAction
}

export interface LoadedTable {
  readonly table: {
    readonly id: string
    readonly status: string
    readonly version: number
    /** Seconds a turn may take (30, 45 or 60), or none. */
    readonly turn_seconds?: number | null
    readonly view?: { readonly deadline?: string | null } | null
  }
  readonly seats: readonly { readonly seat: number; readonly user_id: string }[]
  readonly state: cards.Match | null
}

export interface Commit {
  /** The version the table had when loaded; the save fails if it changed since. */
  readonly version: number
  readonly status: 'playing' | 'finished'
  readonly view: OnlineView
  readonly state: cards.Match
  readonly hands: readonly (readonly number[])[]
}

export type TableError =
  'invalid_request' | 'not_found' | 'not_seated' | 'table_closed' | 'not_full' | 'already_started' | 'not_expired' | cards.MoveError

export type Decision =
  | { readonly ok: true; readonly seat: cards.Seat; readonly commit: Commit }
  | { readonly ok: false; readonly status: number; readonly error: TableError }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The request body: `{table_id, action: 'start' | 'next_hand' | 'timeout'}` or `{table_id, action: 'move', move}`. Null when malformed. */
export function parseTableRequest(body: unknown): TableRequest | null {
  if (typeof body !== 'object' || body === null) return null
  const o = body as Record<string, unknown>
  if (typeof o.table_id !== 'string' || !UUID.test(o.table_id)) return null
  if (o.action === 'start' || o.action === 'next_hand' || o.action === 'timeout')
    return { tableId: o.table_id, action: { action: o.action } }
  if (o.action !== 'move') return null
  const move = cards.parseMove(o.move)
  return move ? { tableId: o.table_id, action: { action: 'move', move } } : null
}

const fail = (status: number, error: TableError): Decision => ({ ok: false, status, error })

/** Most computer moves one timed-out turn can take (draw, a few combinations, discard). */
const MAX_BOT_MOVES = 40

/** Decides what an action by `userId` does to the table at time `now` (ms); nothing is saved here. */
export function decide(
  loaded: LoadedTable | null,
  userId: string,
  action: TableAction,
  random: () => number,
  now: number = Date.now(),
): Decision {
  if (!loaded?.table) return fail(404, 'not_found')
  const mine = loaded.seats.find((s) => s.user_id === userId)
  if (!mine) return fail(403, 'not_seated')
  const seat = mine.seat as cards.Seat
  const { status, version } = loaded.table
  const seconds = loaded.table.turn_seconds ?? null
  const previous = loaded.table.view?.deadline ?? null

  // A turn's deadline starts when the turn passes to a player and holds through their moves.
  const commitOf = (m: cards.Match, before: cards.Match | null): Commit => {
    const running = seconds !== null && !m.winner && m.hand.phase !== 'over'
    const sameTurn =
      before !== null && before.hand.phase !== 'over' && before.hand.turn === m.hand.turn && before.results.length === m.results.length
    const deadline = !running ? null : sameTurn && previous ? previous : new Date(now + seconds * 1000).toISOString()
    return {
      version,
      status: m.winner ? 'finished' : 'playing',
      view: { ...cards.tableView(m), deadline },
      state: m,
      hands: m.hand.hands,
    }
  }

  if (action.action === 'start') {
    if (status !== 'waiting') return fail(409, 'already_started')
    if (loaded.seats.length !== 4) return fail(409, 'not_full')
    return { ok: true, seat, commit: commitOf(cards.newMatch(random), null) }
  }

  if (status !== 'playing' || !loaded.state) return fail(409, 'table_closed')
  const state = loaded.state

  try {
    if (action.action === 'timeout') {
      if (seconds === null || !previous || now < Date.parse(previous)) return fail(409, 'not_expired')
      const late = state.hand.turn
      let m = state
      for (let i = 0; i < MAX_BOT_MOVES && !m.winner && m.hand.phase !== 'over' && m.hand.turn === late; i++) m = cards.botMatchStep(m)
      return { ok: true, seat, commit: commitOf(m, state) }
    }
    const next = action.action === 'move' ? cards.matchStep(state, seat, action.move) : cards.nextHand(state, random)
    return { ok: true, seat, commit: commitOf(next, state) }
  } catch (e) {
    if (e instanceof cards.CardMoveError) return fail(422, e.code)
    throw e
  }
}

/** A random number in [0, 1) from the system's secure generator, for shuffling. */
export const secureRandom = (): number => crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32
